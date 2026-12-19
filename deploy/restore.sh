#!/usr/bin/env bash
# Restores the backups into a separate database. Run it without arguments for help.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  cat << 'END'
Brings the database back from the backups, next to the live one, which keeps running untouched:

  deploy/restore.sh '2026-12-19 14:30:00 UTC'   as it was at that moment
  deploy/restore.sh latest                      as recent as the backups reach

Look at the result, then decide:

  deploy/restore.sh --make-live                 run SAPSucks on the restored database from now on
  deploy/restore.sh --discard                   delete the restored database
END
}

fail() { echo "$1" >&2; exit 1; }
compose() { docker compose --profile restore "$@"; }
container() { compose ps --all --quiet "$1"; }
# The volume in which a database container keeps its files.
volume() {
  docker inspect "$(container "$1")" \
    --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}'
}

# Sends the newest changes to the backups, if there still is a live database that can.
archive_newest_changes() {
  local sql=(docker compose exec -T db psql -X -qtA -U sapsucks -d sapsucks -c) segment
  segment=$("${sql[@]}" 'SELECT pg_walfile_name(pg_switch_wal())' 2> /dev/null) || return 0
  for _ in $(seq 60); do
    [ "$("${sql[@]}" "SELECT last_archived_wal COLLATE \"C\" >= '$segment' FROM pg_stat_archiver")" != t ] || return 0
    sleep 1
  done
  echo 'The newest changes could not be archived. Going on with what the backups have.' >&2
}

restore() { # moment, or latest
  local moment=$1 started=$SECONDS
  if [ "$moment" != latest ]; then
    moment=$(date --utc --date="$moment" '+%Y-%m-%d %H:%M:%S.%6N+00') || fail "Write the time like '2026-12-19 14:30:00 UTC'."
    [[ $moment < $(date --utc '+%Y-%m-%d %H:%M:%S') ]] || fail "$moment is in the future."
  fi
  [ -z "$(container restored-db)" ] || fail 'There already is a restored database. Use --make-live or --discard first.'
  docker image inspect sapsucks-app sapsucks-postgres > /dev/null 2>&1 || docker compose build

  echo "Restoring the database as of $moment"
  archive_newest_changes
  RESTORE_TIME=$moment
  RESTORE_ID=$(date --utc +%Y%m%d%H%M%S)
  RESTORED_JWT_SECRET=$(openssl rand -hex 32)
  export RESTORE_TIME RESTORE_ID RESTORED_JWT_SECRET
  if ! compose up --detach --wait restored-db; then
    compose logs --no-log-prefix --tail 30 restored-db >&2
    discard
    echo 'The restore failed, see above. These are the backups:' >&2
    docker compose run --rm --no-deps backup pgbackrest info >&2
    exit 1
  fi

  # The passwords may have changed since that moment; .env has the current ones.
  local sql=(compose exec -T restored-db psql -X -q -v ON_ERROR_STOP=1 --single-transaction -U sapsucks -d sapsucks)
  "${sql[@]}" << 'SQL'
\getenv owner_password POSTGRES_PASSWORD
ALTER ROLE sapsucks PASSWORD :'owner_password';
SQL
  "${sql[@]}" < deploy/postgres/app-role.sql

  # Its health check asks /api/ready.
  compose up --detach --wait restored-app
  cat << END
Restored in $((SECONDS - started)) seconds, and the app is ready on it. The live database has not changed.
  Look at it:  docker compose exec restored-db psql -U sapsucks
  Use it:      deploy/restore.sh --make-live
  Delete it:   deploy/restore.sh --discard
END
}

make_live() {
  [ -n "$(container restored-db)" ] || fail 'There is no restored database.'
  local restored previous=
  restored=$(volume restored-db)
  [ -z "$(container db)" ] || previous=$(volume db)

  echo 'SAPSucks stops for about a minute and then continues on the restored database.'
  echo 'What was entered after the moment you restored will not be there.'
  [ -z "$previous" ] || echo "The present database stays in the volume $previous."
  read -r -p 'Type yes to go on: ' answer
  [ "$answer" = yes ] || fail 'Nothing changed.'

  # Two servers on the same files would destroy them, so remove every container that has them first.
  compose rm --stop --force app backup monitor db restored-app restored-db
  touch .env
  sed -i '/^DB_VOLUME=/d' .env
  [ -z "$(tail -c 1 .env)" ] || echo >> .env
  echo "DB_VOLUME=$restored" >> .env
  docker compose up --detach --wait
  # Restoring to a moment from now on needs a backup from now on.
  docker compose exec -T backup backup now

  echo 'SAPSucks runs on the restored database.'
  [ -z "$previous" ] || echo "Once you are sure that you don't need the previous one: docker volume rm $previous"
}

discard() {
  [ -n "$(container restored-db)" ] || fail 'There is no restored database.'
  local restored
  restored=$(volume restored-db)
  compose rm --stop --force restored-app restored-db
  docker volume rm "$restored" > /dev/null
  echo 'Deleted the restored database.'
}

case ${1:-} in
  --make-live) make_live ;;
  --discard) discard ;;
  '' | -*) usage; exit 2 ;;
  *) restore "$1" ;;
esac
