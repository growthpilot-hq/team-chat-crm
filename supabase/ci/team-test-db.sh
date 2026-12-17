#!/bin/sh
# Applies every migration to a throwaway local Postgres and checks the team
# access rules. Needs Postgres.app (it ships pgvector). Leaves nothing running.
set -eu
cd "$(dirname "$0")/.."
BIN="${PG_BIN:-/Applications/Postgres.app/Contents/Versions/latest/bin}"
DIR="$(mktemp -d)"
PORT=55461
trap '"$BIN/pg_ctl" -D "$DIR/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$DIR"' EXIT

"$BIN/initdb" -D "$DIR/data" -U postgres --auth=trust >/dev/null
"$BIN/pg_ctl" -D "$DIR/data" -o "-p $PORT -k $DIR -c listen_addresses=''" -l "$DIR/log" -w start >/dev/null
run() { "$BIN/psql" -h "$DIR" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }

run -f ci/team-local-stubs.sql
for f in migrations/*.sql; do run -f "$f" >/dev/null 2>"$DIR/err" || { echo "FAILED $f"; cat "$DIR/err"; exit 1; }; done
for f in migrations/061_staff_numbers.sql migrations/062_hardening.sql migrations/063_bots.sql migrations/064_followups.sql migrations/071_lead_links.sql migrations/072_sales.sql migrations/073_outbox.sql; do run -f "$f" >/dev/null 2>&1 || { echo "$f is not safe to run twice"; exit 1; }; done
echo "all migrations applied"
run -At -f ci/team-access.sql
run -At -f ci/team-sales.sql

echo "-- privileged functions a signed-in user can call:"
run -At -c "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
    AND p.prorettype <> 'trigger'::regtype ORDER BY 1" | tr '\n' ' '
echo
