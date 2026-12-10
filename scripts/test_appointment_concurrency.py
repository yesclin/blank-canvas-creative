"""Run the actual booking migrations in an isolated temporary PostgreSQL.

Run as a non-root account: runuser -u nobody -- python3 scripts/test_appointment_concurrency.py
No production connection, credentials, patient data or persistent test server.
"""
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import uuid

ROOT = Path(__file__).resolve().parents[1]
CLINIC = "10000000-0000-0000-0000-000000000001"
OTHER = "10000000-0000-0000-0000-000000000002"
PATIENT = "20000000-0000-0000-0000-000000000001"
PRO = "30000000-0000-0000-0000-000000000001"
USER = "40000000-0000-0000-0000-000000000001"


def main():
    with tempfile.TemporaryDirectory(prefix="yesclin-booking-", dir="/tmp") as tmp:
        env = dict(os.environ, PGHOST=tmp, PGPORT="55439", PGDATABASE="postgres", PGUSER="nobody")
        data = str(Path(tmp) / "db")
        subprocess.run(["initdb", "-D", data, "-A", "trust", "--no-locale"], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["pg_ctl", "-D", data, "-l", str(Path(tmp) / "postgres.log"), "-o", f"-k {tmp} -p 55439 -h '' -c max_connections=12 -c shared_buffers=16MB", "-w", "start"], check=True, stdout=subprocess.DEVNULL)

        def sql(query, fail=False):
            result = subprocess.run(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"], input=query, text=True, capture_output=True, env=env)
            if not fail and result.returncode:
                raise AssertionError(result.stderr)
            return result

        def payload(day, start="09:00", end="10:00", status="nao_confirmado"):
            return dict(clinic_id=CLINIC, patient_id=PATIENT, professional_id=PRO,
                        scheduled_date=f"2099-01-{day:02}", start_time=start, end_time=end,
                        status=status, created_source="public_patient", duration_minutes=60)

        def statement(value, rpc=True):
            if rpc:
                return "SELECT public.create_appointment('" + json.dumps(value) + "'::jsonb);"
            return "INSERT INTO appointments(id,clinic_id,patient_id,professional_id,scheduled_date,start_time,end_time,status) VALUES ('%s','%s','%s','%s','%s','%s','%s','%s');" % (
                uuid.uuid4(), value["clinic_id"], value["patient_id"], value["professional_id"], value["scheduled_date"], value["start_time"], value["end_time"], value["status"])

        try:
            sql("""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE TABLE profiles(user_id uuid,clinic_id uuid);
CREATE FUNCTION user_clinic_id(uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$ SELECT clinic_id FROM profiles WHERE user_id=$1 LIMIT 1 $$;
CREATE TABLE clinics(id uuid PRIMARY KEY,public_booking_enabled boolean);
CREATE FUNCTION is_public_booking_enabled(uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS $$ SELECT coalesce((SELECT public_booking_enabled FROM clinics WHERE id=$1),false) $$;
CREATE TABLE professionals(id uuid PRIMARY KEY,clinic_id uuid);
CREATE TABLE patients(id uuid PRIMARY KEY,clinic_id uuid);
CREATE TABLE appointments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),clinic_id uuid NOT NULL,patient_id uuid NOT NULL,professional_id uuid NOT NULL,
scheduled_date date NOT NULL,start_time time NOT NULL,end_time time NOT NULL,duration_minutes int DEFAULT 30,appointment_type text DEFAULT 'consulta',payment_type text DEFAULT 'particular',
specialty_id uuid,room_id uuid,insurance_id uuid,procedure_id uuid,notes text,is_fit_in boolean DEFAULT false,is_first_visit boolean DEFAULT false,is_return boolean DEFAULT false,
status text DEFAULT 'nao_confirmado',care_mode text DEFAULT 'presencial',meeting_provider text,expected_value numeric,amount_expected numeric DEFAULT 0,treatment_package_id uuid,created_source text DEFAULT 'internal',booking_reference text);
GRANT USAGE ON SCHEMA public,auth TO anon,authenticated;
GRANT INSERT ON appointments TO anon,authenticated; GRANT SELECT,UPDATE ON appointments TO authenticated;
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_insert ON appointments FOR INSERT TO anon WITH CHECK(created_source='public_patient' AND is_public_booking_enabled(clinic_id));
CREATE POLICY member_insert ON appointments FOR INSERT TO authenticated WITH CHECK(clinic_id=user_clinic_id(auth.uid()));
CREATE POLICY member_read ON appointments FOR SELECT TO authenticated USING(clinic_id=user_clinic_id(auth.uid()));
CREATE POLICY member_update ON appointments FOR UPDATE TO authenticated USING(clinic_id=user_clinic_id(auth.uid()));
CREATE FUNCTION check_slot_available(uuid,uuid,date,time,time) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS $$ SELECT NOT EXISTS(SELECT 1 FROM appointments WHERE clinic_id=$1 AND professional_id=$2 AND scheduled_date=$3 AND status NOT IN ('cancelado','faltou') AND start_time<$5 AND end_time>$4) $$;
""")
            sql(f"INSERT INTO clinics VALUES('{CLINIC}',true),('{OTHER}',true); INSERT INTO professionals VALUES('{PRO}','{CLINIC}'); INSERT INTO patients VALUES('{PATIENT}','{CLINIC}'); INSERT INTO profiles VALUES('{USER}','{CLINIC}');")
            migrations = sorted(path for path in (ROOT / "supabase/migrations").glob("*.sql") if "CREATE OR REPLACE FUNCTION public.enforce_appointment_no_overlap()" in path.read_text())
            assert len(migrations) >= 2, "Booking migrations missing"
            for path in migrations:
                sql(path.read_text())

            # Exercise the real public wrapper and the P0-2 migration without
            # connecting to production or consuming its rate-limit counters.
            sql("""
CREATE FUNCTION enforce_rate_limit(text,text,integer,integer) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
CREATE FUNCTION request_client_ip() RETURNS text LANGUAGE sql AS $$ SELECT 'isolated-test'::text $$;
""")
            wrapper_source = (ROOT / "supabase/migrations/20260914000559_84adbc3a-e089-4ec4-8cc6-28393f01b955.sql").read_text()
            wrapper_start = wrapper_source.index("CREATE OR REPLACE FUNCTION public.get_booked_slots(")
            wrapper_end = wrapper_source.index("ALTER FUNCTION public.check_slot_available", wrapper_start)
            for path in sorted((ROOT / "supabase/migrations").glob("*.sql")):
                if "CREATE OR REPLACE FUNCTION public.get_booked_slots__inner(" in path.read_text():
                    sql(path.read_text())
            sql(wrapper_source[wrapper_start:wrapper_end])
            sql((ROOT / "supabase/tests/booked_slots_status_consistency.sql").read_text())
            print("PASS finalized occupies public booked slots, availability check and overlap trigger; canceled/absent release slots")

            # Both sessions start together; winner keeps the transaction open
            # so the loser must wait and then observe the committed reservation.
            for day, modes in [(1, (True, True)), (2, (False, False)), (3, (True, False))]:
                barrier = threading.Barrier(2)

                def reserve(rpc):
                    barrier.wait()
                    role = "SET LOCAL ROLE anon;" if rpc else ""
                    return sql("BEGIN;" + role + statement(payload(day), rpc) + "SELECT pg_sleep(0.3); COMMIT;", fail=True)

                with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                    results = list(pool.map(reserve, modes))
                assert sum(result.returncode == 0 for result in results) == 1, [result.stderr for result in results]
                assert any("APPOINTMENT_SLOT_OCCUPIED" in result.stderr for result in results)
                assert sql(f"SELECT count(*) FROM appointments WHERE scheduled_date='2099-01-{day:02}'").stdout.strip() == "1"
                print(f"PASS concurrent {'rpc' if modes[0] else 'direct'}/{'rpc' if modes[1] else 'direct'}: one success, one conflict")

            # Partial overlap and containment fail; touching endpoints succeeds.
            for start, end in [("09:30", "10:30"), ("08:30", "10:30")]:
                result = sql(statement(payload(1, start, end), False), fail=True)
                assert result.returncode and "APPOINTMENT_SLOT_OCCUPIED" in result.stderr
            sql(statement(payload(1, "10:00", "11:00"), False))
            # Existing inactive statuses do not occupy a slot; finalized does.
            for day, status in [(4, "cancelado"), (5, "faltou")]:
                sql(statement(payload(day, status=status), False))
                sql(statement(payload(day), False))
            sql(statement(payload(6, status="finalizado"), False))
            assert "APPOINTMENT_SLOT_OCCUPIED" in sql(statement(payload(6), False), fail=True).stderr
            # Moving an adjacent appointment into an occupied interval fails.
            result = sql("UPDATE appointments SET start_time='09:30' WHERE scheduled_date='2099-01-01' AND start_time='10:00';", fail=True)
            assert result.returncode and "APPOINTMENT_SLOT_OCCUPIED" in result.stderr
            result = sql("UPDATE appointments SET status='confirmado' WHERE scheduled_date='2099-01-04' AND status='cancelado';", fail=True)
            assert result.returncode and "APPOINTMENT_SLOT_OCCUPIED" in result.stderr
            # Unrelated updates to finalized historical rows remain possible.
            sql("UPDATE appointments SET notes='technical test' WHERE scheduled_date='2099-01-06';")
            # Real caller policies, not elevated execution, remain in force.
            sql(f"BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='{USER}';" + statement(payload(7)) + "COMMIT;")
            value = payload(8); value["clinic_id"] = OTHER
            result = sql(f"BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='{USER}';" + statement(value) + "COMMIT;", fail=True)
            assert result.returncode and "APPOINTMENT_NOT_AUTHORIZED" in result.stderr
            value = payload(8); value["created_source"] = "internal"
            assert "APPOINTMENT_NOT_AUTHORIZED" in sql("BEGIN; SET LOCAL ROLE anon;" + statement(value) + "COMMIT;", fail=True).stderr
            print("PASS overlaps, boundaries, statuses, rescheduling, reactivation, historical edits and caller permissions")
        finally:
            subprocess.run(["pg_ctl", "-D", data, "-m", "immediate", "-w", "stop"], check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    main()