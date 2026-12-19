# Operations runbook

## Service checks

- `GET /api/health` is a process liveness check and does not touch dependencies.
- `GET /api/ready` verifies auth configuration and access to the migrated user
  table. Remove an instance from service whenever it returns 503.
- Every API response includes `X-Request-Id`. Application logs are JSON and use
  the same `requestId`; credential-like fields are redacted.

Alert on sustained readiness failures, HTTP 5xx rate, latency, authentication
rate-limit events, container restarts, database saturation, disk/WAL growth,
backup failure, and replication lag. Forward stdout/stderr to a protected log
platform with an explicit retention policy.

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

## Operator commands

Run these from the migration image, for example
`docker compose run --rm migrate pnpm invite:create`, or from a checkout with the
same environment.

- `pnpm invite:create [--email address] [--days 14]` creates a single-use code
  for a new organization while `REGISTRATION_MODE` is `invite`. A wrong, used or
  expired code and one meant for another address all get the same answer. When
  someone reports that their code does not work, create a new one.
- `pnpm org:reopen [slug]` opens an organization that its owner closed. Without
  a slug it lists the closed ones. Check that the request comes from an owner:
  the audit log has the closing as `CLOSE` and the reopening as `REOPEN`.
- `pnpm org:delete-closed [slug]` permanently deletes organizations that have
  been closed for `CLOSED_ORGANIZATION_RETENTION_DAYS`. It shows the rows in
  every table first and needs the slug typed as confirmation. Each organization
  goes in one transaction: if anything fails, nothing is deleted. Its audit log
  goes with it, so file the output. If someone still needs the data, reopen the
  organization and let its owner export it.

## Triage

1. Record the deployment version, first failure time, request IDs, affected
   tenant(s), and whether data integrity may be involved.
2. Check `/api/health`, `/api/ready`, recent structured error events, container
   state, PostgreSQL health, connection usage, and the last migration job.
3. Remove unhealthy instances from the load balancer. Do not repeatedly restart
   a process if a migration or data-integrity failure is suspected.
4. Preserve relevant logs and database evidence with access restricted to the
   incident team.

## Authentication incident

- Suspected refresh-token theft: deactivate the affected user or revoke all of
  that user's refresh-token families, then investigate access logs. Protected
  requests revalidate both the user and a live session family.
- Broad token-signing compromise: replace `JWT_SECRET`, deploy all instances,
  revoke active refresh sessions as appropriate, and require reauthentication.
- Repeated sign-in attacks: the proxy's access log shows who they come from and
  how many it refused (`docker compose logs proxy`, status 429). Lower the limits
  in `deploy/proxy/routes.yml`, or block the addresses in your provider's
  firewall. `auth.rate_limited` events with the scope `login` are attempts from
  browsers that never signed in to that account. The account's user can keep
  signing in from a browser used before (scope `login-known-device`).
- Sole-owner password loss: direct the owner to `/recover-account` and require
  the saved recovery code. Successful recovery revokes all sessions and returns
  a replacement code that must be stored immediately. Verify the
  `OWNER_CREDENTIAL_RECOVERY` audit event; never request, log, or transmit the
  plaintext code through a support ticket.
- Lost password and recovery code: there is deliberately no support override.
  Escalate to the approved database recovery process with dual control and a
  complete audit trail.

## Rollback

Application rollback is allowed only while the database remains compatible
with the previous release. Do not reverse a migration by editing the Prisma
migration table. For an incompatible or destructive migration, stop writes and
follow the reviewed database recovery plan, normally restoring to a new
database and validating it before switching traffic.

After rollback, run `/api/ready`, authentication smoke tests, tenant-isolation
tests, and the critical ERP transaction smoke test before restoring traffic.

## Restore drill

1. Restore the latest base backup and WAL stream into an isolated network.
2. Validate the expected recovery timestamp and migration state.
3. Start one application instance against the restored database with temporary
   secrets and no outbound integrations.
4. Run readiness, tenant-count reconciliation, financial-control totals, and
   representative read-only workflows. For financial-control totals, open
   Finance → Reports → Ledger reconciliation for representative tenants: the
   receivables (1100), inventory (1200) and payables (2000) control accounts
   must match their sub-ledgers (`finance.reports.reconciliation` reports the
   count of mismatches).
5. Destroy the drill environment securely and record achieved RPO/RTO, errors,
   and follow-up owners.
