# SAPSucks

Open source ERP that doesn't suck (or cost a fortune).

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
git clone https://github.com/sapsucks/sapsucks.git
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

Create production organizations through `/register`. The initial owner receives
a 256-bit recovery code exactly once after registration. Save it in a password
manager or secure offline location before continuing; SAPSucks stores only its
cryptographic digest and cannot retrieve it. The `/recover-account` flow can
reset a sole active owner's password without an email provider, revokes every
existing session, and replaces the consumed code. A signed-in owner can also
establish or replace the code from the Change password / Account security page
after confirming the current password.

### Docker

```bash
# Start everything
docker-compose up -d

# The app will be available at http://localhost:8877
```

## Tech Stack

- **Frontend**: Next.js 16, React 19, Tailwind CSS
- **Backend**: tRPC, Node.js
- **Database**: PostgreSQL, Prisma ORM
- **Auth**: Built-in (JWT + refresh tokens)

## License

AGPL-3.0 - See [LICENSE](LICENSE) for details.

Commercial licenses available for organizations that need proprietary modifications.
