#!/usr/bin/env bash
# Checks the backups of a running production stack with the demo data. It ends with the loss of the
# whole server, and recovery from the backups kept elsewhere.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; exit 1; }
sql() { docker compose exec -T db psql -X -qtA -v ON_ERROR_STOP=1 -U sapsucks -d sapsucks -c "$1"; }
backup() { docker compose exec -T backup "$@"; }
journals() { sql "SELECT count(*) || ' journals, ' || sum(total_debits) FROM fin_journals"; }
live_containers() { docker compose ps --quiet db app | xargs docker inspect --format '{{.Id}} {{.State.StartedAt}}'; }
backups_on_server() { backup pgbackrest --repo=1 info --output=json | jq '.[0].backup | length'; }

echo '== Restore drill'
before=$(live_containers)
deploy/restore-drill.sh
[ "$(live_containers)" = "$before" ] || fail 'the drill restarted live containers'
[ -z "$(docker volume ls --quiet | grep _restored_ || true)" ] || fail 'the drill left its database behind'

echo '== A moment that the backups do not reach'
if deploy/restore.sh '2020-01-01 00:00:00 UTC'; then fail 'restored a moment before the first backup'; fi
if deploy/restore.sh 'next week'; then fail 'restored the future'; fi
[ "$(live_containers)" = "$before" ] || fail 'a failed restore restarted live containers'

echo '== A backup that fails is noticed'
docker compose exec -T db chmod 0 /var/lib/pgbackrest/backup
if backup backup now; then fail 'a failed backup looked successful'; fi
if backup check-backups; then fail 'the check did not notice'; fi
if deploy/restore-drill.sh; then fail 'the drill passed without a readable backup'; fi
docker compose exec -T db chmod 750 /var/lib/pgbackrest/backup
backup check-backups

echo '== Backups away from the server'
docker run --detach --name storage --publish 9000:7070 --env ROOT_ACCESS_KEY=ci-key --env ROOT_SECRET_KEY=ci-only-secret \
  versity/versitygw:v1.12.0 --region eu-central-1 posix /tmp
docker exec storage mkdir /tmp/example-sapsucks-backups
sed -e 's|^\(PGBACKREST_REPO2_S3_ENDPOINT\)=.*|\1=http://storage.example:9000|' \
  -e 's|^\(PGBACKREST_REPO2_S3_KEY\)=.*|\1=ci-key|' \
  -e 's|^\(PGBACKREST_REPO2_S3_KEY_SECRET\)=.*|\1=ci-only-secret|' \
  -e 's|^# \(PGBACKREST_REPO2_S3_URI_STYLE\)|\1|' \
  -e "s|^\(PGBACKREST_REPO2_CIPHER_PASS\)=.*|\1=$(openssl rand -base64 48)|" .env.offsite.example > .env.offsite
docker compose up --detach --wait
backup pgbackrest --repo=2 info
info=backup/sapsucks/backup.info
backup grep -q backrest-version "/var/lib/pgbackrest/$info" || fail "$info has changed its format"
[ "$(docker exec storage sh -c "grep -c backrest-version /tmp/example-sapsucks-backups/sapsucks/$info")" = 0 ] ||
  fail 'the copy is not encrypted'

echo '== Old backups go once newer ones reach back far enough'
backup backup now
[ "$(backups_on_server)" -ge 2 ] || fail 'there should be several backups'
# Expire them the way the backup service does, with the clock 20 days ahead.
docker run --rm --volumes-from "$(docker compose ps --quiet backup)" \
  --env PGBACKREST_REPO1_RETENTION_FULL="$(backup printenv PGBACKREST_REPO1_RETENTION_FULL)" \
  --env LD_PRELOAD=/usr/lib/faketime/libfaketime.so.1 --env FAKETIME=+20d \
  sapsucks-postgres sh -c 'LD_PRELOAD= apk add --quiet --no-cache libfaketime && gosu postgres pgbackrest --log-level-console=info expire'
[ "$(backups_on_server)" = 1 ] || fail 'the old backups are still there'
backup check-backups

echo '== The server is lost'
sql "INSERT INTO organizations (id, name, slug, updated_at) VALUES ('last', 'Last change', 'last-change', now())"
segment=$(sql 'SELECT pg_walfile_name(pg_switch_wal())')
until [ "$(sql "SELECT last_archived_wal >= '$segment' FROM pg_stat_archiver")" = t ]; do sleep 1; done
expected=$(journals)
docker compose kill
docker compose down --volumes --remove-orphans
# The passwords in .env are newer than the ones in the backups.
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/; s/^APP_DB_PASSWORD=.*/APP_DB_PASSWORD=$(openssl rand -hex 24)/" .env
deploy/restore.sh latest
echo yes | deploy/restore.sh --make-live
[ "$(journals)" = "$expected" ] || fail "expected $expected but got $(journals)"
[ "$(sql "SELECT name FROM organizations WHERE id = 'last'")" = 'Last change' ] || fail 'the last change is missing'
curl --silent --fail --insecure --output /dev/null \
  --json "{\"json\":{\"email\":\"owner@example.com\",\"password\":\"$SEED_ADMIN_PASSWORD\"}}" https://localhost/api/trpc/auth.login
backup check-backups

echo '== Backups go on after that'
deploy/restore-drill.sh
