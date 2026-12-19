#!/usr/bin/env bash
# Checks the app's database role in a running Compose stack.
set -euo pipefail

owner() { docker compose exec -T db psql -X -q -v ON_ERROR_STOP=1 -U sapsucks -d sapsucks "$@"; }
app() { docker compose exec -T -e PGPASSWORD="$APP_DB_PASSWORD" db psql -X -q -v ON_ERROR_STOP=1 -h db -U sapsucks_app "$@"; }
deploy() { docker compose up --detach --wait --wait-timeout 120; }
ready() { curl --silent --fail --output /dev/null http://127.0.0.1:8877/api/ready; }
fail() { echo "FAILED: $1" >&2; exit 1; }

echo "== The app connects as its own role"
roles=$(owner -tA -c "SELECT DISTINCT usename FROM pg_stat_activity WHERE client_addr IS NOT NULL")
[ "$roles" = sapsucks_app ] || fail "connected over the network: $roles"

echo "== The role can work with rows, also in new tables, and is refused everything else"
owner -c 'CREATE TABLE later_migration (id serial PRIMARY KEY, note text)'
app -d sapsucks < deploy/ci/app-role-limits.sql
owner -c 'DROP TABLE later_migration'
if app -d sapsucks -c 'SELECT lo_create(0)'; then fail 'it can create large objects'; fi
if app -d postgres -c 'SELECT 1'; then fail 'it can use another database'; fi

echo "== Every deployment restores the rights the role should have"
owner -c 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sapsucks_app'
if ready; then fail 'the app was ready without rights to its tables'; fi
deploy
ready

echo "== A role that can do more stops the deployment"
owner -c 'ALTER ROLE sapsucks_app CREATEDB'
if deploy; then fail 'the deployment accepted a role that can create databases'; fi
owner -c 'ALTER ROLE sapsucks_app NOCREATEDB'
deploy
ready
