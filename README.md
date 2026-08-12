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

- Node.js 20+
- PostgreSQL 16+
- pnpm

### Development

```bash
# Clone the repo
git clone https://github.com/sapsucks/sapsucks.git
cd sapsucks

# Install dependencies
pnpm install

# Set up environment
cp .env.example .env
# Edit .env with your database URL and secrets

# Push database schema
pnpm db:push

# Start development server
pnpm dev
```

### Docker

```bash
# Start everything
docker-compose up -d

# The app will be available at http://localhost:3000
```

## Tech Stack

- **Frontend**: Next.js 14, React, Tailwind CSS
- **Backend**: tRPC, Node.js
- **Database**: PostgreSQL, Prisma ORM
- **Auth**: Built-in (JWT + refresh tokens)

## License

AGPL-3.0 - See [LICENSE](LICENSE) for details.

Commercial licenses available for organizations that need proprietary modifications.
