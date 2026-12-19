# Production deployment

This document defines the minimum supported production posture for SAPSucks.
The application is not ready to receive traffic until every check below passes.

## Required platform

- Node.js 22.24.0 and pnpm 11.19.0, or the pinned container image.
- PostgreSQL 16 with encrypted transport, private networking, automated backups,
  point-in-time recovery, and a dedicated least-privilege application role.
- An HTTPS reverse proxy or ingress. Production refresh cookies are `Secure`,
  `HttpOnly`, `SameSite=Strict`, and cannot work over plain HTTP.
  `docker-compose.production.yml` includes one.
- A secrets manager. Never store `JWT_SECRET`, `DATABASE_URL`, database
  passwords, backups, or environment files in the image or repository.
- Rate limiting at the proxy. The limits inside the application count per process
  and per account; they do not stop one visitor from trying many accounts.

## Secrets and environment

Generate a JWT secret with at least 32 random characters:

```sh
openssl rand -base64 48
```

Set `JWT_SECRET`, `DATABASE_URL`, and the environment documented in
`.env.example`. `JWT_SECRET` has no fallback and known example values are
rejected. Rotate it through a coordinated deployment; rotation invalidates all
access tokens, while refresh-cookie sessions can obtain new access tokens only
after the new version is live.

Set `TRUST_PROXY=true` only if clients cannot reach the application except
through a controlled proxy that overwrites `X-Forwarded-For`. Otherwise leave
it false. `docker-compose.production.yml` sets it, because there the bundled
proxy is the only way in.

While it is false, all clients look like one address, so strangers can use up
the sign-in attempts of an account by failing on purpose. Browsers that have
signed in to the account before are counted apart, and a correct owner recovery
code always works, so this only holds up people on a new device. Limit requests
at the proxy as well: each sign-in attempt takes its own request and keeps the
server busy for about a quarter of a second, whether or not the account exists.

## Who can create an organization

`REGISTRATION_MODE` decides who can use `/register`:

- `invite`, the default in production: people who have an invite code;
- `open`, the default everywhere else: anyone who can reach the site;
- `closed`: nobody.

With any other value the readiness check fails and nobody can sign up.

Create a code for every new organization, including the first one. The migration
image contains the command, because the application image has no package manager:

```sh
pnpm invite:create --email owner@example.com --days 14
docker compose run --rm migrate pnpm invite:create --email owner@example.com
```

Each code creates one organization and expires, after 14 days unless `--days`
says otherwise. With `--email`, only someone who registers with that address can
use it. The code is printed once and only its digest is stored, so send it to
the new owner through a private channel. If `APP_URL` holds the address of the
site, the command also prints a link that fills in the code.

## Owner credential recovery

- Onboard production organizations through `/register`. The newly registered
  owner must save the one-time recovery code in an approved password manager or
  secure offline escrow before leaving the confirmation screen.
- The code is a 256-bit bearer secret. SAPSucks stores only a domain-separated
  SHA-256 digest, never logs either the plaintext or digest, and cannot display
  the code again. Anyone holding the code and owner email can reset that owner,
  so protect it separately from the password and database backups.
- `/recover-account` is intentionally limited to an organization's sole active,
  non-deleted owner. A successful recovery atomically changes the password,
  revokes all refresh sessions, consumes the old code, returns one replacement
  code, and records a secret-free audit event.
- A signed-in owner can use Account security → Owner recovery to establish or
  replace a code after confirming the current password. This supports legacy or
  demo-seeded organizations and lost-code rotation without printing a secret in
  seed/deployment logs; it does not revoke otherwise valid sessions.
- Recovery attempts are application-rate-limited. Enforce an additional
  distributed rate limit at the trusted ingress for multi-replica deployments,
  and alert on `auth.rate_limited` plus `OWNER_CREDENTIAL_RECOVERY` events.
- If both the owner password and recovery code are lost, there is no email or
  support bypass. Follow an approved, audited database recovery procedure rather
  than weakening the public endpoint.

## Exporting, closing and deleting an organization

Under Administration → Organization, an owner can download everything the
organization has stored as one JSON file. Only password hashes, sessions and the
digests of recovery and invite codes are left out. An export keeps one database
connection busy until it is downloaded, for 30 minutes at most, and each
application process runs two at a time. The audit log records every one as
`EXPORT`.

The owner can close the organization in the same place, after confirming the
password and typing its name. That signs everyone out at once and blocks
sign-in, owner recovery and exports. Nothing is deleted, the users' email
addresses stay taken, and `pnpm org:reopen` undoes it.

`CLOSED_ORGANIZATION_RETENTION_DAYS` says how long an organization is kept after
it was closed, before it can be deleted for good. The default is 3653 days,
which is ten years: many countries require accounting records to be kept for six
to ten years, also after a company stops using the system they are in. Check
which rules and contracts apply to your users before you lower it.

Nothing is deleted automatically. `pnpm org:delete-closed` lists what each due
organization has stored and deletes it, with its users and audit log, only after
you type its slug. Backups keep the data until they expire.

## Database deployment

Never use `prisma db push` in production. Back up the database, review the SQL
in every migration, then run exactly once per release:

```sh
pnpm db:migrate:deploy
```

The container image exposes a dedicated `migration` target. `docker compose`
runs it to completion before starting the application. On Kubernetes or a
similar platform, run that target as a pre-deployment Job and stop the rollout
if it fails.

### Database roles

SAPSucks uses two PostgreSQL roles:

- The owner has the tables and runs the migrations. In Docker Compose it is
  `sapsucks`, with `POSTGRES_PASSWORD`.
- The app connects as `sapsucks_app`, with `APP_DB_PASSWORD`. It can read, add,
  change and delete rows. It owns nothing and cannot create, alter, drop or
  truncate anything, so a fault in the app cannot change the schema or switch
  off the checks that keep journals balanced.

`deploy/postgres/app-role.sql` creates the app's role and gives it its rights.
Docker Compose runs it after every migration, also on databases that were
created before the role existed. It stops the deployment if the role can do more
than it should.

With managed PostgreSQL, create the database with an owner role that may create
roles (the administrator account your provider gives you is enough; it does not
have to be a superuser). Then do this for every release, always as that owner:

```sh
export OWNER_DATABASE_URL='postgresql://OWNER:PASSWORD@HOST:5432/sapsucks?sslmode=require'
export APP_DB_PASSWORD='the password of the app role'
DATABASE_URL="$OWNER_DATABASE_URL" pnpm db:migrate:deploy
psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f deploy/postgres/app-role.sql
```

Start the app with
`DATABASE_URL=postgresql://sapsucks_app:APP_DB_PASSWORD@HOST:5432/sapsucks?sslmode=require`.

Schema migrations must be backward compatible during rolling deployments.
Destructive column and table removal requires a later release after all old
application instances have been removed and backups have been verified.

## Container deployment

`docker-compose.yml` runs PostgreSQL, the migrations and the application.
`docker-compose.production.yml` adds the HTTPS proxy. Create `.env`:

```sh
cat > .env <<EOF
COMPOSE_FILE=docker-compose.yml:docker-compose.production.yml
DOMAIN=erp.example.com
ACME_EMAIL=admin@example.com
POSTGRES_PASSWORD=$(openssl rand -hex 24)
APP_DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -base64 48)
EOF
```

`DOMAIN` must already point to the server, and ports 80 and 443 must be open:
Let's Encrypt checks that before it issues the certificate. `ACME_EMAIL` is the
contact address it asks for. Then build and start:

```sh
docker compose up --detach --build --wait
docker compose ps
```

The proxy redirects HTTP to HTTPS, gets and renews the certificate, and limits
each visitor address: about 10 sign-ins, registrations or recoveries a minute, 60
session refreshes a minute, 100 requests a second for everything else, and 1 MiB
per request. The numbers are in `deploy/proxy/routes.yml`. No other container is
reachable from outside. The application runs as non-root with Linux capabilities
dropped. The image liveness probe uses `/api/health`; `/api/ready` also checks
the database.

Use Docker Engine on Linux, not Docker Desktop and not rootless Docker: those
hide the address of the visitor, so that everyone would share one limit.

Let visitors reach this proxy directly. Behind another proxy or a CDN, all of
them would seem to come from there and share one limit. With Cloudflare, for
example, choose "DNS only" for the name.

## Release gates

Every release must pass:

```sh
pnpm install --frozen-lockfile
pnpm exec prisma validate
pnpm db:generate
pnpm lint
pnpm typecheck
pnpm test:coverage
pnpm build
pnpm audit --prod --audit-level high
docker build --target migration .
docker build --target runner .
```

Also prove migration from the current production schema on a restored database,
two-tenant isolation tests, authentication/authorization tests, and an HTTPS
browser smoke test covering registration recovery-code capture, owner recovery,
login, refresh, logout, and one critical ERP flow.

## Backups and recovery

- Enable encrypted daily base backups and continuous WAL archiving or the
  managed PostgreSQL equivalent.
- Define business-approved RPO and RTO values before launch.
- Keep backups in a separate account or security boundary with retention locks.
- Perform and record a restore drill at least quarterly and before destructive
  migrations.
- Treat database backups as secrets because they contain password hashes,
  refresh-token hashes, customer data, and financial records.

See `docs/RUNBOOK.md` for health checks, incident response, rollback, and
session revocation.
