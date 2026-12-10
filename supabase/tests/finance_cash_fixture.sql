-- Disposable PostgreSQL only: minimal schema, real caller RLS, no production connection.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
CREATE TABLE profiles(user_id uuid,clinic_id uuid);
CREATE TABLE cash_registers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),clinic_id uuid,opened_by uuid,status text,opened_at timestamptz DEFAULT now(),opening_amount numeric DEFAULT 0);
CREATE TABLE payment_methods(id uuid PRIMARY KEY,clinic_id uuid);
CREATE TABLE finance_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),clinic_id uuid,appointment_id uuid,patient_id uuid,professional_id uuid,
  type text,status text DEFAULT 'pendente',amount numeric,paid_amount numeric DEFAULT 0,description text,payment_method_id uuid,payment_method text,
  received_by uuid,created_by uuid,origin text,transaction_date date,notes text,paid_at timestamptz);
CREATE TABLE cash_movements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),clinic_id uuid,cash_register_id uuid REFERENCES cash_registers(id),movement_type text,
  amount numeric,payment_method_id uuid,transaction_id uuid REFERENCES finance_transactions(id),description text,performed_by uuid NOT NULL,performed_at timestamptz DEFAULT now(),
  CONSTRAINT cash_movements_movement_type_check CHECK(movement_type IN ('sangria','suprimento','recebimento','ajuste','abertura','fechamento')));
CREATE TABLE appointments(id uuid PRIMARY KEY,clinic_id uuid,patient_id uuid,professional_id uuid,appointment_type text,
  amount_received numeric DEFAULT 0,amount_expected numeric,amount_due numeric,payment_status text,has_pending_payment boolean,payment_method_id uuid);
CREATE TABLE appointment_payments(clinic_id uuid,appointment_id uuid,patient_id uuid,professional_id uuid,payment_method_id uuid,finance_transaction_id uuid,
  received_amount numeric,received_at timestamptz,received_by uuid,installments int,installment_number int,authorization_code text,due_date date,notes text,status text);
GRANT USAGE ON SCHEMA public,auth TO authenticated;
GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO authenticated;
CREATE FUNCTION user_clinic_id(uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$ SELECT clinic_id FROM profiles WHERE user_id=$1 LIMIT 1 $$;
ALTER TABLE finance_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY finance_scope ON finance_transactions TO authenticated USING(clinic_id=user_clinic_id(auth.uid())) WITH CHECK(clinic_id=user_clinic_id(auth.uid()));
ALTER TABLE cash_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY cash_scope ON cash_movements TO authenticated USING(clinic_id=user_clinic_id(auth.uid())) WITH CHECK(clinic_id=user_clinic_id(auth.uid()));
ALTER TABLE cash_registers ENABLE ROW LEVEL SECURITY;
CREATE POLICY register_scope ON cash_registers TO authenticated USING(clinic_id=user_clinic_id(auth.uid())) WITH CHECK(clinic_id=user_clinic_id(auth.uid()));
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
CREATE POLICY appointment_scope ON appointments TO authenticated USING(clinic_id=user_clinic_id(auth.uid())) WITH CHECK(clinic_id=user_clinic_id(auth.uid()));
ALTER TABLE appointment_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_scope ON appointment_payments TO authenticated USING(clinic_id=user_clinic_id(auth.uid())) WITH CHECK(clinic_id=user_clinic_id(auth.uid()));
INSERT INTO profiles VALUES ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001');
INSERT INTO cash_registers(id,clinic_id,opened_by,status,opening_amount) VALUES
('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','aberto',50);
INSERT INTO payment_methods VALUES ('60000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001');
INSERT INTO appointments(id,clinic_id,patient_id,professional_id,appointment_type,amount_expected,amount_due,payment_status) VALUES
('70000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','consulta',200,200,'pendente');