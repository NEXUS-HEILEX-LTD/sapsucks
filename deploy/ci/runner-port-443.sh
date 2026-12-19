#!/usr/bin/env bash
# Some GitHub runners have a process of their own on 127.0.0.2:443. Docker then cannot publish port 443
# on all addresses: https://github.com/actions/runner-images/issues/15496. On such a runner, the
# following steps publish the proxy on 127.0.0.1 only.
set -euo pipefail

if [ -z "$(sudo ss --listening --tcp --numeric --no-header 'sport = :443')" ]; then
  echo 'Port 443 is free.'
  exit
fi
sudo ss --listening --tcp --numeric --processes 'sport = :443'
cat > /tmp/runner-ports.yml <<'END'
services:
  proxy:
    ports: !override ["127.0.0.1:80:80", "127.0.0.1:443:443"]
END
echo "COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.yml:docker-compose.production.yml}:/tmp/runner-ports.yml" >> "$GITHUB_ENV"
