#!/usr/bin/env bash
# Checks that the proxy gets a trusted certificate by itself when DOMAIN is a real name. The test server
# of Let's Encrypt issues it, after it has found the proxy under that name.
set -euo pipefail

export DOMAIN=erp.example.com ACME_EMAIL=admin@example.com ACME_CA_SERVER=https://pebble:14000/dir
docker compose up --detach --wait pebble visitor-a
docker compose up --detach --wait proxy

docker compose exec -T visitor-a curl --silent --insecure https://pebble:15000/roots/0 > /tmp/test-authority.pem
for _ in $(seq 30); do
  if curl --silent --fail --cacert /tmp/test-authority.pem --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/ready"; then
    echo " over HTTPS with a certificate for $DOMAIN"
    exit 0
  fi
  sleep 1
done
echo "FAILED: no trusted certificate for $DOMAIN after 30 seconds" >&2
exit 1
