#!/usr/bin/env bash
# Starts an empty S3 server outside of the Compose project, as the storage away from the server, and
# fills in .env.offsite for it.
set -euo pipefail

docker rm --force storage > /dev/null 2>&1 || true
docker run --detach --name storage --publish 9000:7070 --env ROOT_ACCESS_KEY=ci-key --env ROOT_SECRET_KEY=ci-only-secret \
  versity/versitygw:v1.12.0 --region eu-central-1 posix /tmp
docker exec storage mkdir /tmp/example-sapsucks-backups
sed -i -e 's|^\(PGBACKREST_REPO2_S3_ENDPOINT\)=.*|\1=http://storage.example:9000|' \
  -e 's|^\(PGBACKREST_REPO2_S3_KEY\)=.*|\1=ci-key|' \
  -e 's|^\(PGBACKREST_REPO2_S3_KEY_SECRET\)=.*|\1=ci-only-secret|' \
  -e 's|^# \(PGBACKREST_REPO2_S3_URI_STYLE\)|\1|' \
  -e "s|^\(PGBACKREST_REPO2_CIPHER_PASS\)=.*|\1=$(openssl rand -base64 48)|" .env.offsite
