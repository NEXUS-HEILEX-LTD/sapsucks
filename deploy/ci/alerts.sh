#!/usr/bin/env bash
# Checks the alerts of a running production stack: one when a problem starts, one when it is over.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; exit 1; }
wait_for() { deploy/ci/alerts-received.sh "$@"; }

# Start counting from zero.
docker compose up --detach --no-deps --force-recreate webhook

echo '== Every problem is reported once'
# With these limits, everything is too old and too full.
BACKUP_MAX_AGE_HOURS=0 WAL_MAX_AGE_MINUTES=0 DISK_MAX_USED_PERCENT=0 docker compose up --detach --no-deps monitor
docker compose stop app
wait_for 'PROBLEM: The app is not ready' 1
wait_for 'PROBLEM: The last good backup in repository 1 is .*The last changes were archived' 1
wait_for 'PROBLEM: The disk with the database is [0-9]*% full' 1
sleep 5
wait_for PROBLEM 3

echo '== So is its end, also by a new monitor'
docker compose up --detach --wait app monitor
wait_for 'SOLVED: The app is ready' 1
wait_for 'SOLVED: The backups are up to date' 1
wait_for 'SOLVED: There is enough disk space' 1
sleep 5
wait_for PROBLEM 3
wait_for SOLVED 3

echo '== A certificate that is not valid counts as a problem'
TEST_AUTHORITY=/etc/ssl/cert.pem docker compose up --detach --no-deps monitor
wait_for 'PROBLEM: The app is not ready (curl: (60) SSL certificate' 1
docker compose up --detach --no-deps monitor
wait_for 'SOLVED: The app is ready' 2

echo '== Logs cannot fill the disk'
for container in $(docker compose --file docker-compose.yml --file docker-compose.production.yml ps --all --quiet --orphans=false); do
  docker inspect "$container" --format '{{.Name}} {{index .HostConfig.LogConfig.Config "max-size"}} {{index .HostConfig.LogConfig.Config "max-file"}}' |
    grep ' 10m 5$' || fail 'a container keeps unlimited logs'
done
