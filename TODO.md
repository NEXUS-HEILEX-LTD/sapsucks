# What's left

Updated 2026-12-20. What is done is in the commit history. [docs/ACCOUNTING.md](docs/ACCOUNTING.md)
describes how the books are kept, and what the software can't do yet.

## Before a first company relies on it

These need a person, not code.

- [ ] **Accountant:** have one check [docs/ACCOUNTING.md](docs/ACCOUNTING.md) against the company's country and habits.
- [ ] **Server:** rent one, choose a domain, and arrange storage for backups somewhere else, a chat webhook for
  alerts, and an uptime check from outside. [docs/PRODUCTION.md](docs/PRODUCTION.md) has the steps.
- [ ] **Restore drill on that server:** run `deploy/restore-drill.sh` there and note how long it takes. The targets
  are to lose at most 15 minutes of work and to be back within 4 hours. So far, the drill has only run in CI, on a
  small database.
- [ ] **Trial month:** [move the company in](docs/ACCOUNTING.md#moving-in-from-another-system), run SAPSucks next to its
  existing books for a full month, close the month in both, and compare.

## Choices you can still change

The accounting rules are in the guide. These are the others:

- **Sign-up** in production needs an invite code. Codes work once, for 14 days unless you say otherwise.
- **Closed organizations** are kept for ten years before they can be deleted. Nobody can sign in meanwhile, and
  their users' email addresses stay taken.
- **Roles:** accountants can credit and write off invoices and close months; only administrators and owners can reopen
  a month. Warehouse staff can't record customer returns, because a return is a credit note. Accountants can look at
  products and warehouses, because they enter opening stock.
- **Imports** take up to 5,000 rows and 5 MB at a time. Two customers with the same name need different email addresses.
- **Retiring** a customer, vendor or product is refused while there is open business with it.
- **Reorder levels** are per product and compare with what is available in all warehouses together.
- **Prices:** quantity prices start at one unit, so a fraction of a unit takes the one-unit price.
- **Overdue and expired** documents get that status when someone next opens them, not on a schedule.
- **Two people changing the same thing** at once: the second is asked to try again.
- **Reprinting:** issued invoices and credit notes never change. Quotes and purchase orders are printed with today's
  company and customer details.
- **Contributions:** the README offers commercial licenses besides the AGPL. That needs an agreement with everyone who
  contributes code, so settle its terms before accepting any.

## Later

- [ ] Send documents by email. This needs a mail provider.
- [ ] Invoice lines for freight and services, and vendor bills without a purchase order.
- [ ] Returns to vendors after billing, and partial shipments.
- [ ] Bank reconciliation, several currencies, and tax by line.
- [ ] Import files with the dates and decimal commas of the company's own spreadsheet. For now, dates have to be written
  like 2026-12-31 and numbers like 1234.56.
- [ ] Import money that customers or the company paid in advance. The guide has a way around it.
- [ ] Date an invoice on the day it is sent. It keeps the day it was created, so a draft left over from a closed month
  has to be cancelled and made again.
- [ ] A second step when signing in.
- [ ] A command to list and withdraw invite codes.
- [ ] The settings page saves all its fields at once, so if two people edit it, the last one wins.
- [ ] Open sign-up reveals whether an email address is registered. In invite mode only someone with a valid code can
  learn that.
- [ ] Prisma 7. Until then, two packages that Prisma's command line uses are pinned to fixed versions in
  `pnpm-workspace.yaml`.
