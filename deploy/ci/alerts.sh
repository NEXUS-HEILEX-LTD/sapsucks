#!/usr/bin/env bash
# Checks the alerts of a running production stack: one when a problem starts, one when it is over.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; docker compose logs --no-log-prefix webhook monitor >&2; exit 1; }
count() { docker compose logs --no-log-prefix webhook | grep -c "$1" || true; }
wait_for() { # text, how often it should have arrived
  for _ in $(seq 60); do
    if [ "$(count "$1")" = "$2" ]; then echo "ok: $1"; return; fi
    sleep 1
  done
  fail "$1 arrived $(count "$1") times instead of $2"
}

export ALERT_WEBHOOK_URL=http://webhook:8080/ MONITOR_INTERVAL_SECONDS=1
docker compose up --detach --wait webhook monitor
docker compose exec -T monitor monitor test
wait_for 'SAPSucks on localhost: This is a test' 1

echo '== Every problem is reported once'
# With these limits, everything is too old and too full.
BACKUP_MAX_AGE_HOURS=0 WAL_MAX_AGE_MINUTES=0 DISK_MAX_USED_PERCENT=0 docker compose up --detach --no-deps monitor
docker compose stop app
wait_for 'PROBLEM: The app is not ready' 1
wait_for 'PROBLEM: The last good backup in repository 1 is .*The last changes were archived' 1
wait_for 'PROBLEM: The disk with the database is [0-9]*% full' 1
sleep 5
[ "$(count PROBLEM)" = 3 ] || fail 'a problem was reported again'

echo '== So is its end, also by a new monitor'
docker compose up --detach --wait app monitor
wait_for 'SOLVED: The app is ready' 1
wait_for 'SOLVED: The backups are up to date' 1
wait_for 'SOLVED: There is enough disk space' 1
sleep 5
[ "$(count PROBLEM)" = 3 ] && [ "$(count SOLVED)" = 3 ] || fail 'something was reported again'

echo '== Logs cannot fill the disk'
for container in $(docker compose --file docker-compose.yml --file docker-compose.production.yml ps --all --quiet --orphans=false); do
  docker inspect "$container" --format '{{.Name}} {{index .HostConfig.LogConfig.Config "max-size"}} {{index .HostConfig.LogConfig.Config "max-file"}}' |
    grep ' 10m 5$' || fail 'a container keeps unlimited logs'
done
