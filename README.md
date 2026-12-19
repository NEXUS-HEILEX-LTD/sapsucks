# SAPSucks

Open source ERP that doesn't suck (or cost a fortune).

> **Preview release.** SAPSucks has not run a real company's books yet, so try it
> with sample data first. [TODO.md](TODO.md) lists what is left before that.

## What is this?

SAPSucks is a free, open-source ERP system for small and mid-market businesses. It includes:

- **Sales** - Customers, quotes, orders, invoices
- **Inventory** - Products, warehouses, stock tracking
- **Purchasing** - Vendors, purchase orders, bills
- **Finance** - Chart of accounts, journals, AR/AP, reports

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

Docker Compose runs the production image with PostgreSQL. It needs three secrets:

```bash
# Creates .env. If you already have one, set these three values in it instead.
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" > .env
echo "APP_DB_PASSWORD=$(openssl rand -hex 24)" >> .env
echo "JWT_SECRET=$(openssl rand -base64 48)" >> .env

docker compose up -d --build

# Prints an invite code for creating the first organization at /register
docker compose run --rm migrate pnpm invite:create
```

The app listens on port 8877. Production sign-in only works over HTTPS, so put an
HTTPS proxy in front of it; [docs/PRODUCTION.md](docs/PRODUCTION.md) lists
everything a live deployment needs. To try SAPSucks on your own computer, use the
development setup above.

## Tech Stack

- **Frontend**: Next.js 16, React 19, Tailwind CSS
- **Backend**: tRPC, Node.js
- **Database**: PostgreSQL, Prisma ORM
- **Auth**: Built-in (JWT + refresh tokens)

## License

AGPL-3.0 - See [LICENSE](LICENSE) for details.

Commercial licenses available for organizations that need proprietary modifications.
