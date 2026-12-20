# Running SAPSucks for real

This guide takes you from an empty server to a running SAPSucks with HTTPS,
backups, alerts and a tested restore. You should be comfortable with a terminal.
Plan half a day.

It aims at two targets: a failure costs you **at most 15 minutes of data**, and
SAPSucks is **back within 4 hours**. [RUNBOOK.md](RUNBOOK.md) is for the time
after that: alerts, restores, upgrades and incidents.

## What you have to bring

SAPSucks cannot provide these for you:

- **A server** with Linux, at least 2 CPUs, 4 GB of memory and 40 GB of disk, for
  example a virtual server with Ubuntu 26.04 LTS. Installing the updates of its
  operating system stays your job.
- **A domain name** for SAPSucks, such as `erp.example.com`, and access to its DNS
  settings.
- **Storage somewhere else**: a bucket at any S3-compatible provider, better not
  the one that runs your server. Without it, losing the server means losing the
  backups too.
- **A webhook** that brings messages to people, for example in Slack, Mattermost
  or Google Chat. Without it, problems only show up in a log.
- **An uptime service** that opens a web page every few minutes and tells you when
  that fails. The alerts come from your server, so they cannot tell you that the
  server itself is gone.
- **A password manager** for the settings. Nobody can read the backups without
  them.

## 1. Prepare the server

1. In the DNS settings, point the domain name to the server: an `A` record with
   its IPv4 address and, only if it has one, an `AAAA` record with its IPv6
   address. Set the TTL to 5 minutes, so that you can move to another server
   quickly.
2. In the firewall of your provider, open ports 22 (SSH), 80 and 443, and nothing
   else.
3. Install [Docker Engine](https://docs.docker.com/engine/install/) from Docker's
   own packages. You need version 27 or later, and Docker Compose 2.24 or later:

   ```sh
   docker version --format '{{.Server.Version}}'
   docker compose version
   ```

   Don't use Docker Desktop or rootless Docker. They hide where visitors come
   from, so that all of them would share one rate limit.

Do everything below with an account that may run `docker`.

## 2. Choose the settings

```sh
git clone https://github.com/NEXUS-HEILEX-LTD/sapsucks.git
cd sapsucks
```

Keep the name of this directory. Docker names the volume with your data after it.

Put your own domain name and email address into the first two lines of this
command. It writes the settings to `.env`, with random passwords. Run it only once:
it would replace the passwords in `.env`, but not those in the database.

<!-- CI runs this: settings -->
```sh
cat > .env <<EOF
DOMAIN=erp.example.com
ACME_EMAIL=admin@example.com
COMPOSE_FILE=docker-compose.yml:docker-compose.production.yml
POSTGRES_PASSWORD=$(openssl rand -hex 24)
APP_DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -base64 48)
EOF
chmod 600 .env
```

`ACME_EMAIL` is the contact address for Let's Encrypt, which issues the
certificate for HTTPS. All other settings are [listed below](#settings).

## 3. Start SAPSucks

<!-- CI runs this: start -->
```sh
docker compose up --detach --build --wait
curl --retry 6 --retry-all-errors https://erp.example.com/api/ready
```

The first command takes about ten minutes the first time. It builds SAPSucks,
creates the database, gets a certificate and takes the first backup. The second
one, with your own domain name, must answer `{"status":"ready"}`.

If something goes wrong, `docker compose ps` shows which part is not healthy, and
`docker compose logs` with the name of that part says why. If `curl` complains
about the certificate, Let's Encrypt could not reach your server: check the DNS
record and the firewall, then run `docker compose restart proxy`.

Only people with an invite can create an organization. Make one for yourself:

<!-- CI runs this: invite -->
```sh
docker compose run --rm migrate pnpm invite:create
```

Open the link it prints and create your organization. Save the recovery code in your
password manager before you leave the page; it is shown only once, and it is the only
way back in if you forget your password.

## 4. Keep backups somewhere else

SAPSucks takes a full backup every day and copies every change into the backups
within about 5 minutes, so you can go back to any moment of the last 14 days. But
so far all of that is on the same server. Send it to your other storage as well:

<!-- CI runs this: offsite-1 -->
```sh
cp .env.offsite.example .env.offsite
chmod 600 .env.offsite
```

Fill in `.env.offsite`. The comments in it explain what goes where. Then:

<!-- CI runs this: offsite-2 -->
```sh
docker compose up --detach --wait
docker compose exec backup pgbackrest info
```

The list must now contain a backup in `repo2`. It is encrypted before it leaves the
server. If the first command takes more than a few minutes, look at
`docker compose logs backup`: usually a key, the bucket or the endpoint is wrong.

Create an access key that can use this bucket only. If your provider offers
versioning or object lock, switch it on for 30 days: then someone who breaks into
the server cannot destroy these backups either.

## 5. Get alerts

Create a webhook in your chat program and add its address to `.env`. For Discord,
put `/slack` behind the address. Then send yourself a test message:

<!-- CI runs this: alerts -->
```sh
echo 'ALERT_WEBHOOK_URL=https://hooks.example.com/your-webhook' >> .env
docker compose up --detach --wait
docker compose exec monitor monitor test
```

You will hear once when a problem starts, and once when it is over, if:

- SAPSucks has not been ready for 3 minutes, or its certificate is not valid;
- the last good backup is older than 26 hours, or changes have not reached the
  backups for 10 minutes;
- a disk is more than 85% full.

Also let your uptime service open `https://erp.example.com/api/ready` every few
minutes. It should expect the status 200.

## 6. Try a restore

A backup is worth nothing until a restore has worked. This proves it, and you can
run it while people work:

<!-- CI runs this: drill -->
```sh
deploy/restore-drill.sh
```

It writes one row, notes the time, writes another row, restores the backups to the
noted time in a separate database, and checks that only the first row is there and
that SAPSucks works with it. It must end with `DRILL PASSED`. Write down the date
and how long the restore took, and repeat this every three months.

## 7. Put the settings in a safe place

Copy `.env` and `.env.offsite` into your password manager now, and again whenever
you change them. These two files and the storage from step 4 are all you need to
[rebuild SAPSucks on a new server](RUNBOOK.md#the-server-is-lost). Without
`.env.offsite`, nobody can read the backups there.

You are done. Regular work from here on: install the updates of the server,
[upgrade SAPSucks](RUNBOOK.md#upgrade), and repeat the drill. The people who keep the
books can now [move the company in](ACCOUNTING.md#moving-in-from-another-system).

# Reference

## What is running

| Container | What it does |
|---|---|
| `proxy` | The only one that can be reached from outside. Redirects HTTP to HTTPS, gets and renews the certificate, and limits what each visitor address may do: about 10 sign-ins, sign-ups or recoveries a minute, 60 session refreshes a minute, 100 requests a second for everything else, and 1 MiB per request. The numbers are in `deploy/proxy/routes.yml`. |
| `app` | SAPSucks itself. Runs without administrator rights. |
| `db` | PostgreSQL 16. |
| `backup` | Takes the daily full backups with [pgBackRest](https://pgbackrest.org). Unhealthy while the backups are too old. |
| `monitor` | Checks the app, the backups and the disk every minute, and sends the alerts. |
| `migrate`, `app-role` | Run once at every start: they update the database and set the rights of the app in it. `migrate` also runs the [commands for operators](RUNBOOK.md#operator-commands). |

Let visitors reach this proxy directly. Behind another proxy or a CDN, all of them
would seem to come from there and share one limit. With Cloudflare, for example,
choose "DNS only" for the name.

## Settings

Change them in `.env`, then run `docker compose up --detach --wait`.

| Setting | Default | Meaning |
|---|---|---|
| `DOMAIN` | required | The name people open. `localhost` is for trying SAPSucks out. |
| `ACME_EMAIL` | none | Switches on certificates from Let's Encrypt. Without it, the proxy uses a certificate that browsers warn about. |
| `POSTGRES_PASSWORD` | required | Password of the database owner. [Changing it](RUNBOOK.md#change-a-password) takes an extra step. |
| `APP_DB_PASSWORD` | required | Password the app uses for the database. |
| `JWT_SECRET` | required | Signs sessions. At least 32 random characters. |
| `REGISTRATION_MODE` | `invite` | [Who can create an organization](#who-can-create-an-organization). |
| `CLOSED_ORGANIZATION_RETENTION_DAYS` | `3653` | [How long a closed organization is kept](#exporting-closing-and-deleting-an-organization) before it may be deleted. |
| `ALERT_WEBHOOK_URL` | none | Where alerts go. |
| `BACKUP_KEEP_DAYS` | `14` | How many days you can go back with the backups on the server. `.env.offsite` has its own number for the copy. |
| `BACKUP_MAX_AGE_HOURS`, `WAL_MAX_AGE_MINUTES`, `DISK_MAX_USED_PERCENT` | `26`, `10`, `85` | When to send an alert. |
| `JWT_EXPIRES_IN`, `REFRESH_TOKEN_EXPIRY_DAYS` | `15m`, `7` | How long a session lasts without being renewed, and how long it can be renewed. |
| `PROXY_IPV6` | `true` | Only set it to `false` if Docker cannot create the network because IPv6 is switched off in the kernel. |
| `ACME_CA_SERVER` | Let's Encrypt | For example `https://acme-staging-v02.api.letsencrypt.org/directory`, to test without using up the limits of Let's Encrypt. Browsers don't trust those certificates. |

Never put `.env`, `.env.offsite` or a copy of the database into the repository or an
image.

## Logs

Every container writes its log to Docker, which keeps the last 50 MB of each on the
server: `docker compose logs --since 1h app`. The lines of the app and the proxy
are JSON. They contain addresses and user ids, but no passwords and nothing that
people search for.

That is enough to look into something that just happened. To keep logs longer, and
to still have them when the server is gone, use a log service. Install its agent on
the server and let it read the Docker container logs
(`/var/lib/docker/containers/*/*-json.log`); every common agent can do that. Don't
switch Docker to another logging driver instead: SAPSucks could then not start
while the log service is unreachable.

Keep the logs there for 90 days, unless your own rules say otherwise, and then have
them deleted, because they contain personal data. Give access only to the people
who look into incidents. Who changed what in the books is not in these logs but in
the audit log inside SAPSucks, which is kept and backed up with the other data.

## Backups

- A full backup every 24 hours, and every change as soon as 16 MB have come
  together, at the latest after 5 minutes. A failed backup is tried again after 10
  minutes.
- A backup is deleted only when a newer one also reaches back far enough, and the
  changes only when no backup needs them anymore.
- The backups on the server are not encrypted, the copy elsewhere is. Treat both
  like the database itself: they contain password hashes, customer data and the
  books.
- Each full backup is a complete, compressed copy. With the default of 14 days,
  about 15 of them are on the disk; `docker compose exec backup pgbackrest info`
  shows their size.
- With `docker compose exec backup backup now` you get an extra one.

## Database roles

SAPSucks uses two PostgreSQL roles:

- The owner has the tables and runs the migrations. In Docker Compose it is
  `sapsucks`, with `POSTGRES_PASSWORD`.
- The app connects as `sapsucks_app`, with `APP_DB_PASSWORD`. It can read, add,
  change and delete rows. It owns nothing and cannot create, alter, drop or
  truncate anything, so a fault in the app cannot change the schema or switch off
  the checks that keep journals balanced.

`deploy/postgres/app-role.sql` creates the app's role and gives it its rights.
Docker Compose runs it after every migration, also on databases that were created
before the role existed. It stops the deployment if the role can do more than it
should.

## Other ways to run it

**With your own HTTPS proxy.** Leave `COMPOSE_FILE` out of `.env`. Then only the
database, the migrations and the app run, and the app listens on
`127.0.0.1:8877`. Sign-in needs HTTPS. Set `APP_URL` to the address of the site, so
that operator commands print complete links. Backups and alerts are then up to you.

Set `TRUST_PROXY=true` if your proxy replaces `X-Forwarded-For` with the address of
the visitor, and nobody can get around it. While it is false, all visitors look like
one address, so strangers can use up the sign-in attempts of an account by failing on
purpose. Browsers that have signed in to the account before are counted apart, and a
correct owner recovery code always works, so this only holds up people on a new
device. Limit requests at the proxy as well, above all the calls named in
`deploy/proxy/routes.yml`: each sign-in attempt takes its own request and keeps the
server busy for about a quarter of a second, whether or not the account exists. Don't
let the proxy buffer responses or cut them off after a minute, because an export can
take longer.

**With managed PostgreSQL.** Use a PostgreSQL 16 service with encrypted
connections, daily backups, point-in-time recovery for at least 14 days, and its
own alerts. Create the database with an owner role that may create roles; the
administrator account of your provider is enough, it does not have to be a
superuser. Then do this for every release, always as that owner:

```sh
export OWNER_DATABASE_URL='postgresql://OWNER:PASSWORD@HOST:5432/sapsucks?sslmode=require'
export APP_DB_PASSWORD='the password of the app role'
DATABASE_URL="$OWNER_DATABASE_URL" pnpm db:migrate:deploy
psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f deploy/postgres/app-role.sql
```

Start the app with
`DATABASE_URL=postgresql://sapsucks_app:APP_DB_PASSWORD@HOST:5432/sapsucks?sslmode=require`.

**On Kubernetes or a similar platform.** Build the `migration` and `runner` targets
of the `Dockerfile`. Run the first one, and then `app-role.sql`, as a job before
each release, and stop the release if one of them fails. Use `/api/health` as the
liveness and `/api/ready` as the readiness probe. With several copies of the app,
the limits inside it count per copy, so the ones at the ingress matter even more.

Never use `prisma db push` on a database with real data.

## Moving an older installation to this setup

If you ran `docker compose up` before this guide existed, your data stays where it
is. Work through steps 1 and 3 to 7 above, and in step 2 only add what is missing
to your existing `.env`: `DOMAIN`, `ACME_EMAIL`, `COMPOSE_FILE` and
`APP_DB_PASSWORD`. Keep `POSTGRES_PASSWORD` and `JWT_SECRET` as they are. Stop the
proxy you used before, because ports 80 and 443 must be free. With a very large
database, the first backup can take longer than the 10 minutes that
`docker compose up` waits for it; then follow it with
`docker compose logs --follow backup`.

## Who can create an organization

`REGISTRATION_MODE` decides who can use `/register`:

- `invite`, the default in production: people who have an invite code;
- `open`, the default everywhere else: anyone who can reach the site;
- `closed`: nobody.

With any other value the readiness check fails and nobody can sign up.

Create a code for every new organization, including the first one:

```sh
docker compose run --rm migrate pnpm invite:create --email owner@example.com --days 14
```

Each code creates one organization and expires, after 14 days unless `--days`
says otherwise. With `--email`, only someone who registers with that address can
use it. The code is printed once and only its digest is stored, so send it to
the new owner through a private channel. The command also prints a link that fills
in the code, as long as it knows the address of the site from `DOMAIN` or `APP_URL`.

## Owner credential recovery

- The newly registered owner must save the one-time recovery code in an approved
  password manager or secure offline escrow before leaving the confirmation
  screen.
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
[Operator commands](RUNBOOK.md#operator-commands) says how to run both.

## Release gates

For maintainers. CI runs all of this for every change (`.github/workflows/ci.yml`):

- lint, types, unit and database tests, the build and the dependency audit;
- the database tests with the rights the app has in production, on a database
  whose owner is not a superuser;
- the browser tests through the proxy, with the production setup from README.md;
- an upgrade of an older installation, and what the app's database role must not
  do;
- the proxy: HTTPS, a certificate for a real domain, the limits, and that nobody
  can get around them;
- one alert per problem, and one when it is over;
- the restore drill, and recovery on a new server from the copy elsewhere;
- the commands of this guide, as they are written here.

Before a release, also review the SQL of every new migration. It must work while
the previous version is still running; remove columns and tables only in a later
release.
