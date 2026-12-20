# Runbook

What to do when something happens, and what to do regularly. It assumes the setup
from [PRODUCTION.md](PRODUCTION.md). Run all commands on the server, in the
`sapsucks` directory.

**Never run `docker compose down --volumes` or `docker volume prune`.** They delete
the database and the backups on the server.

## Take a look

| Question | Command |
|---|---|
| Is everything running? | `docker compose ps` |
| What does a part say? | `docker compose logs --since 1h app` (or `proxy`, `db`, `backup`, `monitor`, `migrate`, `app-role`) |
| Are the backups in order? | `docker compose exec backup check-backups` (no answer means yes) |
| Which backups are there? | `docker compose exec backup pgbackrest info` |
| What is in the database? | `docker compose exec db psql -U sapsucks` |

- `GET /api/health` says whether the app runs at all. It does not look at the
  database.
- `GET /api/ready` also checks the settings for sign-in and the access to the
  database. It answers 503 when something is wrong.
- Every answer of the API carries an `X-Request-Id`, and the app's log lines have the
  same `requestId`. Passwords and tokens never appear in the log.

## When an alert arrives

**The app is not ready.** The message says what went wrong on the way to it:

- Something about a certificate: see `docker compose logs proxy`. Is the domain
  name still pointing to this server, and can port 80 be reached? After fixing
  that, run `docker compose restart proxy`.
- 502 or 504: the app is not running or too busy. 503: the app runs but cannot use
  the database. See `docker compose logs --since 30m app db`.
- If you find nothing, `docker compose up --detach --wait` starts whatever has
  stopped. If it says that `migrate` failed, see
  [below](#if-updating-the-database-fails).

**There is no good backup, or it is too old.** See
`docker compose logs --since 1d backup`. The usual reasons are a full disk and, for
repository 2, an expired access key or a full bucket. Then try again:

```sh
docker compose exec backup backup now
```

**The last changes were archived too long ago.** See
`docker compose logs --since 1h db`. The usual reason is that the other storage
cannot be reached. Nothing is lost yet: the database keeps the changes on its own
disk until they can be sent, up to 5 GB a day. But until then, the backups on the
server stand still as well. If it takes longer than a few hours, go on without the
other storage for now:

```sh
mv .env.offsite .env.offsite.paused
docker compose up --detach --wait
```

Later, rename it back, run the same command again, and take a backup right away
with `docker compose exec backup backup now`. The other storage has a gap until
then.

**The disk is almost full.** `docker system df` shows what Docker uses.
`docker builder prune` and `docker image prune` free the remains of older versions.
Databases left over from restores appear in `docker volume ls` with `_restored_` in
their name; the one in `DB_VOLUME` in `.env` is in use. Otherwise lower
`BACKUP_KEEP_DAYS`, or get a larger disk. When the disk is full, the database
stops.

## Get data back

### Something was changed or deleted by mistake

1. Find out when it happened. The audit log in SAPSucks shows every change with its
   time.
2. Restore the database as it was just before that. This creates a second database
   and leaves the live one alone, so people can go on working. Write the time in
   UTC, or with the offset of your time zone, such as
   `'2026-12-19 15:29:00 +0100'`:

   ```sh
   deploy/restore.sh '2026-12-19 14:29:00 UTC'
   ```

3. Look up what you need, and enter it again in SAPSucks:

   ```sh
   docker compose exec restored-db psql -U sapsucks
   ```

4. Delete the second database:

   ```sh
   deploy/restore.sh --discard
   ```

If too much is wrong to enter it again, you can instead continue on the restored
database. Everything that anyone entered after that moment is then gone from
SAPSucks:

```sh
deploy/restore.sh --make-live
```

The previous database stays on the server. The command tells you its name and how
to delete it later. Until then, you can return to it by putting that name behind
`DB_VOLUME=` in `.env` and running `docker compose up --detach --wait`.

### The database is damaged

If `db` does not start anymore, or its log speaks of corrupted data, restore the
latest state and continue on it:

```sh
deploy/restore.sh latest
deploy/restore.sh --make-live
```

Keep the damaged database until you know what happened to the disk.

### The server is lost

You need `.env` and `.env.offsite` from your password manager. What was entered in
the last minutes before the failure is gone, usually less than 5. Make sure that
the old server stays switched off: two servers must never write to the same
backups.

1. Get a new server and prepare it as in
   [step 1 of the guide](PRODUCTION.md#1-prepare-the-server). Point the domain name
   to it.
2. Get SAPSucks, as in step 2 of the guide, and put both files into its directory.
   If you were not running the latest version, `git checkout` the one you had.
3. Restore from the other storage, and start:

   ```sh
   deploy/restore.sh latest
   deploy/restore.sh --make-live
   ```

Don't run `docker compose up` before that. It would create an empty database, whose
backups don't match the ones you have.

### After every restore

Sign in, look at the latest orders, invoices and payments, and open Finance →
Reports → Ledger reconciliation: receivables (1100), inventory (1200) and payables
(2000) must match their details. Tell people up to which moment their work is
there. Write down what happened, how much was lost and how long it took.

## Restore drill

Every three months, and before an upgrade that removes columns or tables:

```sh
deploy/restore-drill.sh
```

It must end with `DRILL PASSED`. Write down the date and the duration.

Once a year, also practice the loss of the server. Rent a machine for an hour,
leave the domain name alone, and follow [The server is lost](#the-server-is-lost)
until `deploy/restore.sh latest` has succeeded. Stop there: `--make-live` would
start writing to your real backups. Then delete the machine.

## Upgrade

1. Read what has changed, and make sure that the backups are in order:

   ```sh
   docker compose exec backup check-backups
   ```

2. Write down the current version and time. They are your way back:

   ```sh
   git rev-parse HEAD
   date --utc
   ```

3. Get the new version, build it, update the database, and only then switch over.
   If one of these commands fails, don't run the next one: until the last one,
   people go on working with the previous version. The last one interrupts them for
   less than a minute. (`--no-deps` keeps the second one from restarting the running
   database, which it would do whenever PostgreSQL has an update too.)

   ```sh
   git pull
   ```

<!-- CI runs this: upgrade -->
```sh
docker compose build --pull
docker compose run --rm --no-deps migrate
docker compose up --detach --wait
```

Install the updates of the operating system as well, and restart the server when it
asks for it. SAPSucks starts again by itself.

### If updating the database fails

The second command then shows the name of the migration and the reason. The
database is still as it was before, because a migration is applied completely or
not at all. But no other version can be started until you mark this one as undone.
Put its name in place of NAME:

<!-- CI runs this: undo-migration -->
```sh
docker compose run --rm --no-deps migrate pnpm exec prisma migrate resolve --rolled-back NAME
```

Then go back to the previous version as described next, and report the problem.

## Go back to the previous version

Migrations are made so that the previous version still works with the new database.
So it is enough to start the version that you wrote down before the upgrade:

```sh
git checkout VERSION
```

<!-- CI runs this: go-back -->
```sh
docker compose up --detach --build --wait
```

If the new version has damaged data, or its release notes say that the previous one
does not work anymore, also return to the database from before the upgrade, with the
time that you wrote down. Everything entered since then is lost. Versions from before
20 December 2026 need this as soon as an opening invoice or bill has been entered:

```sh
git checkout VERSION
docker compose build
deploy/restore.sh 'TIME'
deploy/restore.sh --make-live
```

Never edit the table of migrations (`_prisma_migrations`) by hand. Later, return to
the newest version with `git checkout main` and upgrade again.

## Operator commands

The `migrate` container runs them, with the same settings as the app:

- `docker compose run --rm migrate pnpm invite:create [--email address] [--days 14]`
  creates a single-use code for a new organization while `REGISTRATION_MODE` is
  `invite`. A wrong, used or expired code and one meant for another address all get
  the same answer. When someone reports that their code does not work, create a new
  one.
- `docker compose run --rm migrate pnpm org:reopen [slug]` opens an organization that
  its owner closed. Without a slug it lists the closed ones. Check that the request
  comes from an owner: the audit log has the closing as `CLOSE` and the reopening as
  `REOPEN`.
- `docker compose run --rm migrate pnpm org:delete-closed [slug]` permanently deletes
  organizations that have been closed for `CLOSED_ORGANIZATION_RETENTION_DAYS`. It
  shows the rows in every table first and needs the slug typed as confirmation. Each
  organization goes in one transaction: if anything fails, nothing is deleted. Its
  audit log goes with it, so file the output. If someone still needs the data, reopen
  the organization and let its owner export it.

## Change a password

Afterwards, copy `.env` into your password manager again.

- `APP_DB_PASSWORD`: put a new one in `.env` and run
  `docker compose up --detach --wait`.
- `JWT_SECRET`: the same. People who are signed in have to reload the page, because
  what their browser has got so far stops working at once.
- `POSTGRES_PASSWORD`: first change it in the database, then in `.env`, then run
  `docker compose up --detach --wait`:

  ```sh
  docker compose exec db psql -U sapsucks -c '\password'
  ```

## Incidents

1. Record the version (`git rev-parse HEAD`), the time of the first failure,
   request ids, the organizations affected, and whether the books may be wrong.
2. Look at the state of the containers, the logs of the app and the database, and
   the last upgrade.
3. Don't keep restarting when a migration or wrong data may be the cause. To stop
   people from working on wrong data, stop the app: `docker compose stop app`.
4. Save the logs before they are overwritten, and let only the people who work on
   the incident see them:
   `docker compose logs --no-color --timestamps > incident.log`.

### Sign-in and accounts

- Many failed sign-ins: the log of the proxy shows where they come from
  (`ClientHost`) and which ones it refused (`"DownstreamStatus":429`). Lower the
  limits in `deploy/proxy/routes.yml`, which takes effect at once, or block the
  addresses in the firewall of your provider. Docker bypasses a firewall on the
  server itself. In the app's log, `auth.rate_limited` events with the scope `login`
  are attempts from browsers that never signed in to that account. The account's
  user can keep signing in from a browser used before (scope `login-known-device`).
- A stolen session: deactivate the user in SAPSucks. That ends all of the user's
  sessions at once. Then look at what happened in the audit log.
- A stolen `JWT_SECRET`: replace it as described above. If you suspect that session
  cookies were stolen too, end all sessions, so that everyone must sign in again:

  ```sh
  docker compose exec db psql -U sapsucks -c 'UPDATE refresh_tokens SET revoked_at = now() WHERE revoked_at IS NULL'
  ```

- A forgotten password of the only owner: send the owner to `/recover-account`,
  with the recovery code saved at registration. This ends all sessions and gives a
  new code that must be saved right away. Check that the audit log has an
  `OWNER_CREDENTIAL_RECOVERY` entry. Never ask for the code, and never send it
  through a ticket or chat.
- Password and recovery code both lost: there is deliberately no way around this.
  Changing the password in the database needs the approval of two people and a
  written record.

## Automatic document statuses

There is no scheduler to run. Quote expiry and overdue invoices and bills are
applied by the application whenever a tenant's quotes, invoices or bills are
listed or read, when the dashboard loads, and before a product, customer or
vendor is deactivated or deleted:

- draft and sent quotes whose valid-until date has passed become `EXPIRED`;
- sent or partially paid invoices, and received or partially paid bills, whose
  due date has passed become `OVERDUE`.

"Passed" means before today's date in the organization's time zone setting, so
a document due today is not yet overdue. Each change writes an audit event with
no user (`EXPIRE` or `MARK_OVERDUE`, with the old status). A tenant that nobody
opens keeps its old statuses until the next read; AR/AP aging uses due dates and
is not affected.
