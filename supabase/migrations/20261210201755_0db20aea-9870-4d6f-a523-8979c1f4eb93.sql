ALTER TABLE public.cash_movements DROP CONSTRAINT cash_movements_movement_type_check;
ALTER TABLE public.cash_movements ADD CONSTRAINT cash_movements_movement_type_check CHECK (movement_type IN ('sangria','suprimento','recebimento','ajuste','abertura','fechamento','despesa','pagamento'));

CREATE OR REPLACE FUNCTION public.record_finance_cash_movement()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO public AS $$
DECLARE v_old numeric := 0; v_new numeric := 0; v_delta numeric; v_actor uuid; v_register uuid;
BEGIN
  IF NEW.status::text NOT IN ('pago','parcial') THEN RETURN NEW; END IF;
  v_new := CASE WHEN NEW.status::text = 'pago' THEN NEW.amount ELSE NEW.paid_amount END;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.clinic_id IS DISTINCT FROM NEW.clinic_id OR OLD.type IS DISTINCT FROM NEW.type THEN
      IF EXISTS (SELECT 1 FROM public.cash_movements WHERE transaction_id=NEW.id) THEN
        RAISE EXCEPTION 'Não é possível alterar a clínica ou o tipo de um lançamento já vinculado ao caixa.';
      END IF;
    END IF;
    v_old := CASE WHEN OLD.status::text='pago' THEN OLD.amount ELSE OLD.paid_amount END;
  END IF;
  v_delta := round(v_new-v_old,2);
  IF v_delta=0 THEN RETURN NEW; END IF;
  -- Never silently backfill old payments or attach a new payment to another user's register.
  v_actor := coalesce(auth.uid(),NEW.received_by,NEW.created_by);
  IF v_actor IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id=v_actor AND clinic_id=NEW.clinic_id) THEN
    RAISE EXCEPTION 'Responsável pelo pagamento não pertence à clínica.';
  END IF;
  SELECT id INTO v_register FROM public.cash_registers
    WHERE clinic_id=NEW.clinic_id AND opened_by=v_actor AND status='aberto'
    ORDER BY opened_at DESC LIMIT 1 FOR UPDATE;
  IF v_register IS NULL THEN
    RAISE EXCEPTION 'Abra seu caixa antes de registrar o recebimento ou a baixa de pagamento.';
  END IF;
  INSERT INTO public.cash_movements(clinic_id,cash_register_id,movement_type,amount,payment_method_id,transaction_id,description,performed_by)
  VALUES (NEW.clinic_id,v_register,
    CASE WHEN v_delta<0 THEN 'ajuste' WHEN NEW.type::text='receita' THEN 'recebimento' ELSE 'despesa' END,
    CASE WHEN v_delta<0 THEN CASE WHEN NEW.type::text='receita' THEN v_delta ELSE -v_delta END ELSE v_delta END,
    NEW.payment_method_id,NEW.id,NEW.description,v_actor);
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.record_finance_cash_movement() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_finance_cash_movement AFTER INSERT OR UPDATE ON public.finance_transactions
FOR EACH ROW EXECUTE FUNCTION public.record_finance_cash_movement();

CREATE OR REPLACE FUNCTION public.receive_appointment_payment(p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO public AS $$
DECLARE a public.appointments%ROWTYPE; v_amount numeric; v_total numeric; v_due numeric; v_expected numeric; v_status text; v_method uuid; v_tx uuid; v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Usuário não autenticado.'; END IF;
  SELECT * INTO a FROM public.appointments WHERE id=(p_input->>'appointmentId')::uuid FOR UPDATE;
  IF a.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id=v_user AND clinic_id=a.clinic_id) THEN
    RAISE EXCEPTION 'Agendamento não encontrado na sua clínica.';
  END IF;
  v_amount := (p_input->>'amountToReceive')::numeric;
  v_method := nullif(p_input->>'paymentMethodId','')::uuid;
  IF v_amount IS NULL OR v_amount<=0 THEN RAISE EXCEPTION 'Valor deve ser maior que zero.'; END IF;
  IF v_method IS NULL OR NOT EXISTS (SELECT 1 FROM public.payment_methods WHERE id=v_method AND clinic_id=a.clinic_id) THEN
    RAISE EXCEPTION 'Forma de pagamento inválida.';
  END IF;
  -- Preserve the current expected-value input (including the procedure fallback), but use locked stored receipts.
  v_expected := coalesce((p_input->>'amountExpected')::numeric,a.amount_expected,0);
  v_total := coalesce(a.amount_received,0)+v_amount;
  v_due := greatest(v_expected-v_total,0);
  v_status := CASE WHEN (v_expected>0 AND v_total>=v_expected) OR (v_expected=0 AND v_amount>0) THEN 'pago' ELSE 'parcial' END;
  UPDATE public.appointments SET amount_received=v_total,amount_due=v_due,payment_status=v_status,
    has_pending_payment=(v_due>0),payment_method_id=v_method WHERE id=a.id;
  IF coalesce((p_input->>'createFinanceTransaction')::boolean,false) THEN
    INSERT INTO public.finance_transactions(clinic_id,appointment_id,patient_id,professional_id,type,description,amount,
      payment_method,payment_method_id,origin,transaction_date,notes,status,paid_at,created_by)
    VALUES (a.clinic_id,a.id,a.patient_id,a.professional_id,'receita','Recebimento do agendamento',v_amount,
      nullif(p_input->>'paymentMethodCode',''),v_method,CASE WHEN a.appointment_type='procedimento' THEN 'procedimento' ELSE 'consulta' END,
      (p_input->>'transactionDate')::date,nullif(p_input->>'notes',''),'pago',now(),v_user) RETURNING id INTO v_tx;
  END IF;
  INSERT INTO public.appointment_payments(clinic_id,appointment_id,patient_id,professional_id,payment_method_id,finance_transaction_id,
    received_amount,received_at,received_by,installments,installment_number,authorization_code,due_date,notes,status)
  VALUES (a.clinic_id,a.id,a.patient_id,a.professional_id,v_method,v_tx,v_amount,now(),v_user,
    coalesce((p_input->>'installments')::integer,1),1,nullif(p_input->>'authorizationCode',''),nullif(p_input->>'dueDate','')::date,nullif(p_input->>'notes',''),'received');
  RETURN jsonb_build_object('newPaymentStatus',v_status,'newAmountReceived',v_total,'newAmountDue',v_due,'financeTransactionId',v_tx);
END $$;
REVOKE EXECUTE ON FUNCTION public.receive_appointment_payment(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.receive_appointment_payment(jsonb) TO authenticated;