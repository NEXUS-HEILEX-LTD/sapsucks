#!/usr/bin/env bash
# Waits until the test webhook has received an alert with this text this many times.
set -euo pipefail

for _ in $(seq 60); do
  received=$(docker compose logs --no-log-prefix webhook | grep -c "$1" || true)
  if [ "$received" = "$2" ]; then echo "ok: $1"; exit; fi
  sleep 1
done
echo "FAILED: '$1' arrived $received times instead of $2" >&2
docker compose logs --no-log-prefix webhook monitor >&2
exit 1
