#!/usr/bin/env bash
# Restore drill: proves that the backups can bring back the database as it was at a chosen moment, and
# that SAPSucks works on it. It can run while people work: it only adds two rows in a schema of its own,
# restores into a separate database, and cleans up after itself.
set -euo pipefail
cd "$(dirname "$0")/.."

live() { docker compose exec -T db psql -X -qtA -v ON_ERROR_STOP=1 -U sapsucks -d sapsucks "$@"; }
restored() { docker compose exec -T restored-db psql -X -qtA -v ON_ERROR_STOP=1 -U sapsucks -d sapsucks "$@"; }

if [ -n "$(docker compose --profile restore ps --all --quiet restored-db)" ]; then
  echo 'There is a restored database already. Finish with that first, see deploy/restore.sh.' >&2
  exit 1
fi
finish() {
  local status=$?
  deploy/restore.sh --discard > /dev/null 2>&1 || true
  live -c 'SET client_min_messages = warning' -c 'DROP SCHEMA IF EXISTS restore_drill CASCADE' || true
  if [ "$status" = 0 ]; then echo 'DRILL PASSED'; else echo 'DRILL FAILED' >&2; fi
}
trap finish EXIT

live -c 'CREATE SCHEMA restore_drill' -c 'CREATE TABLE restore_drill.entries (written text)'
live -c "INSERT INTO restore_drill.entries VALUES ('before')"
sleep 2
moment=$(live -c 'SELECT now()')
sleep 2
live -c "INSERT INTO restore_drill.entries VALUES ('after')"
echo "Wrote one row before $moment and one after it."

# This also waits until the app's /api/ready answers on the restored database.
deploy/restore.sh "$moment"

restored -c "SELECT format('It has %s organizations, %s users and %s journals.',
  (SELECT count(*) FROM organizations), (SELECT count(*) FROM users), (SELECT count(*) FROM fin_journals))"
found=$(restored -c "SELECT string_agg(written, ' and ') FROM restore_drill.entries")
if [ "$found" != before ]; then
  echo "It should have the row from before that moment only, but it has: ${found:-neither}." >&2
  exit 1
fi
echo 'It has the row from before that moment and not the one from after it.'
