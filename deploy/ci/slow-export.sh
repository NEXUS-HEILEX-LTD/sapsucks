#!/usr/bin/env bash
# Exports a large organization over a slow connection, through the proxy of a production setup on
# localhost. "start" begins the download in the background, "finish" waits for it and checks it.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; cat /tmp/export.errors >&2; exit 1; }
rows=240000 # about 100 MB, so 100 seconds at 1 MB a second

start() {
  local code session organization
  code=$(docker compose run --rm -T migrate pnpm --silent invite:create | sed -n 's/^Invite code: *//p')
  session=$(curl --silent --show-error --fail --insecure https://localhost/api/trpc/auth.register \
    --json "{\"json\":{\"email\":\"export@example.com\",\"password\":\"Slow-Export-2026!\",\"name\":\"Export\",\"orgName\":\"Large\",\"inviteCode\":\"$code\"}}")
  organization=$(jq --exit-status --raw-output .result.data.json.user.orgId <<< "$session")
  echo "$organization" > /tmp/export.organization
  docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U sapsucks -d sapsucks -c "
    INSERT INTO audit_logs (id, org_id, entity_type, entity_id, action, new_values)
    SELECT 'large-' || lpad(n::text, 8, '0'), '$organization', 'Test', n::text, 'CREATE', jsonb_build_object('text', repeat('x', 200))
    FROM generate_series(1, $rows) AS n"
  date +%s > /tmp/export.started
  nohup curl --silent --show-error --fail --insecure --limit-rate 1M --request POST \
    --header "Authorization: Bearer $(jq --exit-status --raw-output .result.data.json.accessToken <<< "$session")" \
    --output /tmp/export.json --write-out '%{http_code} %{time_starttransfer} %{time_total}' https://localhost/api/organization/export \
    > /tmp/export.result 2> /tmp/export.errors &
}

finish() {
  local status first seconds sent
  for _ in $(seq 180); do
    [ ! -s /tmp/export.result ] || break
    sleep 1
  done
  read -r status first seconds < /tmp/export.result || true
  [ "$status" = 200 ] || fail 'the export did not arrive'
  sent=$(docker compose logs --no-log-prefix app | jq --raw-input --raw-output --arg organization "$(cat /tmp/export.organization)" \
    'fromjson? | select(.event == "organization.exported" and .orgId == $organization) | .timestamp')
  sent=$(($(date --date "$sent" +%s) - $(cat /tmp/export.started)))
  echo "$(stat --format %s /tmp/export.json) bytes: the first after $first seconds, the last after $seconds. The app was done after $sent."

  [ "${seconds%.*}" -gt 70 ] || fail 'the download was too fast to prove anything'
  [ "$(jq '.tables.AuditLog | length' /tmp/export.json)" -ge "$rows" ] || fail 'the export is incomplete'
  # Had the proxy collected the file first, nothing would have arrived before the app was done.
  [ "$((${first%.*} + 5))" -lt "$sent" ] || fail 'the proxy collected the export'
}

"$1"
