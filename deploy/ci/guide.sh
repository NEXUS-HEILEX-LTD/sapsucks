#!/usr/bin/env bash
# Follows docs/PRODUCTION.md on an empty server, with the commands as they are written there and
# erp.example.com as the domain. Containers stand in for Let's Encrypt, the other storage and the chat;
# the workflow sets the variables that point to them.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; exit 1; }
follow() { # marked block
  echo "== $1"
  deploy/ci/documented-commands.sh docs/PRODUCTION.md "$1" > "/tmp/$1.sh"
  cat "/tmp/$1.sh"
  bash -euo pipefail "/tmp/$1.sh" | tee "/tmp/$1.out"
}

echo "127.0.0.1 $DOMAIN" | sudo tee -a /etc/hosts
follow settings

# The certificate must come by itself. This machine and the monitor only trust the test authority.
docker compose up --detach --wait pebble visitor-a
docker compose exec -T visitor-a curl --silent --insecure https://pebble:15000/roots/0 > /tmp/authority.pem
export CURL_CA_BUNDLE=/tmp/authority.pem
follow start
grep -q '{"status":"ready"}' /tmp/start.out || fail "the app is not ready on $DOMAIN"

follow invite
code=$(sed -n "s|.*https://$DOMAIN/register#invite=||p" /tmp/invite.out)
curl --silent --show-error --fail --output /dev/null "https://$DOMAIN/api/trpc/auth.register" \
  --json "{\"json\":{\"email\":\"owner@example.com\",\"password\":\"$OWNER_PASSWORD\",\"name\":\"Owner\",\"orgName\":\"First company\",\"inviteCode\":\"$code\"}}"
echo 'ok: the invite created the first organization'

follow offsite-1
deploy/ci/offsite-storage.sh
follow offsite-2
grep -q 'repo2: backup set size' /tmp/offsite-2.out || fail 'there is no backup in repo2'

follow alerts
deploy/ci/alerts-received.sh "SAPSucks on $DOMAIN: This is a test" 1

follow drill
grep -q 'DRILL PASSED' /tmp/drill.out || fail 'the drill did not pass'
