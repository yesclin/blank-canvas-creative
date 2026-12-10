"""Exercise the real cash/payment migration in disposable PostgreSQL; no production data.

Run: runuser -u nobody -- python3 scripts/test_finance_cash.py
"""
import os
import concurrent.futures
import threading
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    with tempfile.TemporaryDirectory(prefix="yesclin-cash-", dir="/tmp") as tmp:
        env = dict(os.environ, PGHOST=tmp, PGPORT="55440", PGDATABASE="postgres", PGUSER="nobody")
        db = str(Path(tmp) / "db")
        subprocess.run(["initdb", "-D", db, "-A", "trust", "--no-locale"], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["pg_ctl", "-D", db, "-l", str(Path(tmp) / "postgres.log"), "-o",
                        f"-k {tmp} -p 55440 -h '' -c max_connections=8 -c shared_buffers=16MB", "-w", "start"], check=True, stdout=subprocess.DEVNULL)

        def sql(text):
            result = subprocess.run(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"], input=text,
                                    text=True, capture_output=True, env=env)
            if result.returncode:
                raise AssertionError(result.stderr)
            print(result.stdout.strip())
            if result.stderr.strip():
                print(result.stderr.strip())

        try:
            sql((ROOT / "supabase/tests/finance_cash_fixture.sql").read_text())
            migrations = sorted(p for p in (ROOT / "supabase/migrations").glob("*.sql")
                                if "CREATE OR REPLACE FUNCTION public.record_finance_cash_movement()" in p.read_text())
            assert len(migrations) == 2
            for migration in migrations:
                sql(migration.read_text())
            sql((ROOT / "supabase/tests/finance_cash_reconciliation.sql").read_text())
            barrier = threading.Barrier(2)
            def receive(_):
                barrier.wait()
                sql("""BEGIN; SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='40000000-0000-0000-0000-000000000001';
SELECT receive_appointment_payment('{"appointmentId":"70000000-0000-0000-0000-000000000001","amountToReceive":60,"amountExpected":200,"paymentMethodId":"60000000-0000-0000-0000-000000000001","transactionDate":"2026-12-10","createFinanceTransaction":true}'::jsonb);
SELECT pg_sleep(0.2); COMMIT;""")
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(receive, range(2)))
            sql("""DO $$ BEGIN
IF (SELECT amount_received FROM appointments LIMIT 1)<>120 OR (SELECT sum(amount) FROM cash_movements)<>120
OR (SELECT count(*) FROM appointment_payments)<>2 THEN RAISE EXCEPTION 'Recebimentos concorrentes perderam valor'; END IF;
RAISE NOTICE 'PASS dois recebimentos concorrentes: financeiro e caixa 120, duas parcelas'; END $$;""")
        finally:
            subprocess.run(["pg_ctl", "-D", db, "-m", "immediate", "-w", "stop"], check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    main()