-- Run against finance_cash_fixture.sql + the actual P0-7 migration in isolated PostgreSQL.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='40000000-0000-0000-0000-000000000001';
DO $$
DECLARE c uuid := '10000000-0000-0000-0000-000000000001'; t uuid; e uuid; p uuid; r jsonb; balance numeric; ledger numeric; n int; rejected boolean;
BEGIN
  INSERT INTO finance_transactions(clinic_id,type,status,amount,description) VALUES(c,'receita','pago',100,'teste') RETURNING id INTO t;
  IF NOT EXISTS(SELECT 1 FROM cash_movements WHERE transaction_id=t AND amount=100 AND movement_type='recebimento') THEN RAISE EXCEPTION 'Recebimento sem vínculo correto'; END IF;
  INSERT INTO finance_transactions(clinic_id,type,status,amount,description) VALUES(c,'despesa','pago',30,'teste') RETURNING id INTO e;
  IF NOT EXISTS(SELECT 1 FROM cash_movements WHERE transaction_id=e AND amount=30 AND movement_type='despesa') THEN RAISE EXCEPTION 'Despesa sem saída'; END IF;
  UPDATE finance_transactions SET status='pago' WHERE id=t;
  IF (SELECT count(*) FROM cash_movements WHERE transaction_id=t)<>1 THEN RAISE EXCEPTION 'Baixa duplicada'; END IF;
  UPDATE finance_transactions SET status='cancelado' WHERE id=t;
  UPDATE finance_transactions SET status='pago' WHERE id=t;
  IF (SELECT count(*) FROM cash_movements WHERE transaction_id=t)<>1 THEN RAISE EXCEPTION 'Reabertura duplicou recebimento'; END IF;
  INSERT INTO finance_transactions(clinic_id,type,status,amount,description) VALUES(c,'receita','pendente',80,'teste') RETURNING id INTO p;
  IF EXISTS(SELECT 1 FROM cash_movements WHERE transaction_id=p) THEN RAISE EXCEPTION 'Pendente movimentou caixa'; END IF;
  UPDATE finance_transactions SET status='parcial',paid_amount=20 WHERE id=p;
  UPDATE finance_transactions SET status='pago',paid_amount=80 WHERE id=p;
  IF (SELECT sum(amount) FROM cash_movements WHERE transaction_id=p)<>80 OR (SELECT count(*) FROM cash_movements WHERE transaction_id=p)<>2 THEN RAISE EXCEPTION 'Parcial não registrou apenas os incrementos'; END IF;
  r := receive_appointment_payment(jsonb_build_object('appointmentId','70000000-0000-0000-0000-000000000001','amountToReceive',60,'amountExpected',200,
    'paymentMethodId','60000000-0000-0000-0000-000000000001','transactionDate','2026-12-10','createFinanceTransaction',true));
  IF (r->>'newAmountReceived')::numeric<>60 OR NOT EXISTS(SELECT 1 FROM cash_movements WHERE transaction_id=(r->>'financeTransactionId')::uuid AND amount=60) THEN RAISE EXCEPTION 'RPC sem vínculo'; END IF;
  IF NOT EXISTS(SELECT 1 FROM appointment_payments WHERE finance_transaction_id=(r->>'financeTransactionId')::uuid) THEN RAISE EXCEPTION 'Pagamento sem transação'; END IF;
  SELECT 50+sum(CASE WHEN movement_type='despesa' THEN -amount ELSE amount END) INTO balance FROM cash_movements;
  SELECT 50+sum(CASE WHEN type='receita' THEN amount ELSE -amount END) INTO ledger FROM finance_transactions WHERE status='pago';
  IF balance<>260 OR balance<>ledger THEN RAISE EXCEPTION 'Saldo não reconcilia: caixa %, financeiro %',balance,ledger; END IF;
  UPDATE finance_transactions SET amount=90 WHERE id=t;
  IF NOT EXISTS(SELECT 1 FROM cash_movements WHERE transaction_id=t AND movement_type='ajuste' AND amount=-10) THEN RAISE EXCEPTION 'Correção não registrou diferença'; END IF;
  UPDATE finance_transactions SET amount=100 WHERE id=t;
  UPDATE cash_registers SET status='fechado';
  SELECT count(*) INTO n FROM finance_transactions;
  rejected := false;
  BEGIN
    PERFORM receive_appointment_payment(jsonb_build_object('appointmentId','70000000-0000-0000-0000-000000000001','amountToReceive',40,'amountExpected',200,
      'paymentMethodId','60000000-0000-0000-0000-000000000001','transactionDate','2026-12-10','createFinanceTransaction',true));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'Abra seu caixa%' THEN RAISE; END IF;
    rejected := true;
  END;
  IF NOT rejected OR (SELECT amount_received FROM appointments LIMIT 1)<>60 OR (SELECT count(*) FROM finance_transactions)<>n THEN RAISE EXCEPTION 'Falha no caixa não reverteu todo recebimento'; END IF;
  UPDATE cash_registers SET status='aberto';
  rejected := false;
  BEGIN
    INSERT INTO finance_transactions(clinic_id,type,status,amount,description) VALUES('10000000-0000-0000-0000-000000000002','receita','pago',10,'teste');
  EXCEPTION WHEN insufficient_privilege THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Isolamento A/B falhou'; END IF;
  RAISE NOTICE 'PASS vínculo, despesa, idempotência, parcial, RPC, saldo 260, rollback e isolamento A/B';
END $$;
ROLLBACK;