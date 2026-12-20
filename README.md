# SAPSucks

Open source ERP that doesn't suck (or cost a fortune).

> **Preview release.** SAPSucks has not run a real company's books yet, so try it
> with sample data first. [TODO.md](TODO.md) lists what is left before that.

## What is this?

SAPSucks is a free, open-source ERP system for small and mid-market businesses. It includes:

- **Sales** - Customers, quotes, orders, invoices, credit notes
- **Inventory** - Products, warehouses, stock tracking
- **Purchasing** - Vendors, purchase orders, bills
- **Finance** - Chart of accounts, journals, AR/AP, reports
- **Moving in** - Customers, vendors, products and opening balances from a spreadsheet

[docs/ACCOUNTING.md](docs/ACCOUNTING.md) explains what each step posts, for the
accountant who has to rely on it, and how to
[move in from another system](docs/ACCOUNTING.md#moving-in-from-another-system).

## Quick Start

### Prerequisites

- Node.js 22+
- PostgreSQL 16+
- pnpm 11.19.0

### Development

```bash
# Clone the repo
git clone https://github.com/NEXUS-HEILEX-LTD/sapsucks.git
cd sapsucks

# Install dependencies
pnpm install

# Set up environment
cp .env.example .env
# Edit .env with your database URL, JWT secret, and seed owner credentials

# Create or apply development migrations, then seed sample data
pnpm db:migrate
pnpm db:seed

# Start development server
pnpm dev
```

Create production organizations through `/register`, with an invite code from
`pnpm invite:create` ([docs/PRODUCTION.md](docs/PRODUCTION.md) explains who can
sign up). The initial owner receives a 256-bit recovery code exactly once after
registration. Save it in a password manager or secure offline location before
continuing; SAPSucks stores only its cryptographic digest and cannot retrieve
it. The `/recover-account` flow can reset a sole active owner's password without
an email provider, revokes every existing session, and replaces the consumed
code. A signed-in owner can also establish or replace the code from the Change
password / Account security page after confirming the current password.

### Docker

Docker Compose runs the production images with PostgreSQL and an HTTPS proxy. You need
[Docker Engine](https://docs.docker.com/engine/install/) 27 or later on Linux, and ports 80 and 443.

<!-- CI runs this: quick-start -->
```bash
git clone https://github.com/NEXUS-HEILEX-LTD/sapsucks.git
cd sapsucks

# Creates .env. If you already have one, set these values in it instead.
cat > .env <<EOF
COMPOSE_FILE=docker-compose.yml:docker-compose.production.yml
DOMAIN=localhost
POSTGRES_PASSWORD=$(openssl rand -hex 24)
APP_DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -base64 48)
EOF

docker compose up --detach --build --wait

# Prints the link for creating the first organization
docker compose run --rm migrate pnpm invite:create
```

Open the link it prints. The browser warns about the certificate, because `localhost` can only have a
self-signed one. Before real use, follow [docs/PRODUCTION.md](docs/PRODUCTION.md): it covers your own
domain with a trusted certificate and everything else a live deployment needs.

## Tech Stack

- **Frontend**: Next.js 16, React 19, Tailwind CSS
- **Backend**: tRPC, Node.js
- **Database**: PostgreSQL, Prisma ORM
- **Auth**: Built-in (JWT + refresh tokens)

## License

AGPL-3.0 - See [LICENSE](LICENSE) for details.

Commercial licenses available for organizations that need proprietary modifications.
