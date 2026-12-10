CREATE OR REPLACE FUNCTION public.record_finance_cash_movement()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO public AS $$
DECLARE v_old numeric := 0; v_new numeric := 0; v_recorded numeric := 0; v_delta numeric; v_actor uuid; v_register uuid;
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
    IF OLD.status::text NOT IN ('pago','parcial') THEN
      SELECT coalesce(sum(CASE WHEN movement_type='despesa' THEN amount
        WHEN movement_type='ajuste' AND NEW.type::text='despesa' THEN -amount ELSE amount END),0)
      INTO v_recorded FROM public.cash_movements WHERE transaction_id=NEW.id AND clinic_id=NEW.clinic_id;
      v_old := greatest(v_old,v_recorded);
    END IF;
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