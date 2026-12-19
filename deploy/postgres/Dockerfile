# PostgreSQL with pgBackRest, and the scripts that take, check and restore backups and send alerts.

# Alpine's package brings a second PostgreSQL server along, so only the program is taken from it.
FROM alpine:3.25.1 AS pgbackrest
# Versions before 2.59.3 could choose weak encryption keys.
RUN apk add --no-cache 'pgbackrest>=2.59.3'

# The same release and base as in docker-compose.yml.
FROM postgres:16.16-alpine3.25
RUN apk add --no-cache curl jq libbz2 libssh2
COPY --from=pgbackrest /usr/bin/pgbackrest /usr/local/bin/
COPY pgbackrest.conf /etc/pgbackrest/
COPY backups.jq /usr/local/lib/
COPY backup check-backups monitor restore-and-run /usr/local/bin/
ENV PGBACKREST_STANZA=sapsucks
RUN pgbackrest version && install -d -o postgres -g postgres -m 750 /var/lib/pgbackrest /var/lib/monitor
