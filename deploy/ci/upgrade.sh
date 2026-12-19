#!/usr/bin/env bash
# Upgrades a running production stack with the commands of docs/RUNBOOK.md, goes back to the previous
# version, tries an upgrade whose migration fails, and restarts the server.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; exit 1; }
follow() { # marked block, migration to put in place of NAME
  echo "== $1"
  deploy/ci/documented-commands.sh docs/RUNBOOK.md "$1" | sed "s/NAME/${2:-}/" > "/tmp/$1.sh"
  cat "/tmp/$1.sh"
  bash -euo pipefail "/tmp/$1.sh"
}
ready() { curl --silent --fail --insecure --output /dev/null https://localhost/api/ready; }
table_exists() { docker compose exec -T db psql -U sapsucks -tAc "SELECT to_regclass('$1') IS NOT NULL"; }

# The next version has one more migration.
next=99990101000000_next_version
mkdir "prisma/migrations/$next"
echo 'CREATE TABLE next_version (id integer);' > "prisma/migrations/$next/migration.sql"
follow upgrade
ready || fail 'the new version is not ready'
[ "$(table_exists next_version)" = t ] || fail 'the migration was not applied'

rm -r "prisma/migrations/$next"
follow go-back
ready || fail 'the previous version does not work with the new database'

broken=99990102000000_broken
mkdir "prisma/migrations/$broken"
printf 'CREATE TABLE half_done (id integer);\nSELECT 1 / 0;\n' > "prisma/migrations/$broken/migration.sql"
running=$(docker compose ps --quiet app)
if follow upgrade; then fail 'the broken migration was not noticed'; fi
[ "$(docker compose ps --quiet app)" = "$running" ] || fail 'the app was replaced although the migration failed'
ready || fail 'the previous version stopped although the migration failed'
[ "$(table_exists half_done)" = f ] || fail 'half of the broken migration was applied'

follow undo-migration "$broken"
rm -r "prisma/migrations/$broken"
follow go-back
ready || fail 'going back after the broken migration did not work'

echo '== The server restarts'
sudo systemctl restart docker
for _ in $(seq 60); do
  if ready; then break; fi
  sleep 1
done
ready || fail 'SAPSucks did not start again by itself'
for service in proxy app db backup monitor; do
  docker compose ps --status running --services | grep -x "$service" || fail "$service is not running after a restart"
done
