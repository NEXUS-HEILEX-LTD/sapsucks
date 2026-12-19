# Reporting a security problem

Please don't open a public issue. Use **Report a vulnerability** on this
repository's [Security page](https://github.com/NEXUS-HEILEX-LTD/sapsucks/security)
instead, which only the maintainers can read. Say what an attacker could do, and
how to reproduce it. Use made-up data: never send real company records, passwords
or keys.

Fixes go into `main`. This is a preview release, so there are no older versions
that receive security updates.

If you run SAPSucks yourself, [docs/PRODUCTION.md](docs/PRODUCTION.md) describes the
setup these reports are judged against: HTTPS, rate limits at the proxy, a
restricted database role and tested backups.
