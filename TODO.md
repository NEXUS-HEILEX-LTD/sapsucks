# sapsucks: remaining work

Updated 2026-12-14. The branch `claude/fixes-2026-11-16` is pushed to origin, 49 commits ahead of `main`, with no pull request yet. Its commits:
- 5 from 2026-11-16;
- 23 from 2026-11-17;
- 20 from 2026-11-18, fixing the code review's 15 findings and 4 smaller items, plus one more draft-edit race. Every fix has a test that fails without it.

The 2026-11-17 work did the following:
- Organization routes now return only explicit fields.
- All money arithmetic uses exact decimals.
- Master data and purchase orders are audited, and deleting stocked items is guarded.
- Pickers search and page on the server.
- Receipts and bills select purchase-order lines.
- Drafts can be edited, and draft purchase orders and journals can be deleted.
- Line prices come from the price list.
- Expiry and overdue statuses update automatically.
- Payments can be split across invoices or recorded on account.
- Control accounts are reconciled, cash flow is grouped, and tax is detailed.
- Products have reorder levels.
- Locale, time zone, fiscal year and default settings now take effect.
- User permissions can be edited.
- A bug review fixed 8 issues:
  - reports loaded whole tables into memory;
  - general-ledger opening balances were wrong;
  - duplicate values returned 500;
  - drafts could post to deactivated accounts;
  - line counts were missing;
  - business dates used UTC instead of the organization's date;
  - the default price list was wrong;
  - date cutoffs were wrong.

On 2026-11-18, 702 tests passed, including the database integration tests. Lint, typecheck and build passed, and the migrations showed no drift.

A full review on 2026-12-14 covered auth, tRPC, the UI and all modules. Every confirmed finding was fixed except those listed below, each with a test that fails without the fix. Highlights:
- **Sessions:** two tabs refreshing at once no longer log the user out.
- **Signing out:** clears cached data, so the next user doesn't see it.
- **Errors:** production responses hide internal error details.
- **Receipts:** an earlier receipt can be reversed once later movements of its product are.
- **Retiring partners:** customers and vendors can't be deactivated while they have open documents.
- **Bill numbers:** unique per vendor.
- **Zero totals:** zero-total invoices can be issued.
- **Reversals:** never dated before the original.
- **Trial balance:** shows balances, not just period movements.
- **Dashboard:** follows the ledger.
- **UI:** fixes to 4-decimal inputs, clearing fields, dates in reports and panels, action visibility and CSV formula escaping.

After those fixes, 836 unit tests, lint, typecheck, `prisma validate` and the build pass, and the coverage gate now includes the modules. The 35 PostgreSQL integration tests were **not** run on 2026-12-14, because that machine had no database.

## Verify
- [ ] Open a pull request so CI runs the Docker targets, `compose up --wait`, `/api/ready` and `pnpm audit`. The branch is pushed, but CI runs only for pull requests and `main`, so it has never run on this branch.
- [ ] Run the integration tests against PostgreSQL (`DATABASE_URL` set). The 2026-12-14 fixes also need these database-backed checks:
  - the vendor guard's "billed less than received" column comparison;
  - the orders list's count of active invoices;
  - migration `20261214120000_bill_numbers_per_vendor`, with duplicate bill numbers both within and across vendors;
  - reversing receipt R1 after reversing a later R2;
  - the zero-total invoice and bill paths;
  - the retryable 409 that concurrent draft edits now get.
- [ ] Check the running UI in a browser.
- [ ] Add an HTTPS browser smoke test covering recovery-code capture, owner recovery, login, refresh, logout and one ERP flow. No Playwright or Cypress is set up.
- [ ] Widen the two-tenant isolation tests with more database-backed cases: quotes, journals, adjustments, receipt reversal, pricing, admin, dashboard and reports.
- [x] Code review of `src/modules`: all 15 findings reproduced and fixed on 2026-11-18.
- [x] Full review on 2026-12-14 (auth, tRPC, UI, modules): confirmed findings fixed; the rest are listed below.
- [ ] Remaining edge cases from that review:
  - Reversing an earlier receipt (not the latest) and then receiving again can still leave one cent in 2200.
  - The reconciliation queries don't share one database snapshot.
  - The product-retirement check doesn't refresh document statuses first.

## Ship (PRODUCTION.md gates)
- [ ] Give the database a least-privilege role. Compose runs the migrations and the app as the `POSTGRES_USER` superuser.
- [ ] Set up the platform: a TLS proxy, edge rate limiting, backups with point-in-time recovery, restore drills, alerting and log retention.
- [ ] Upgrade Prisma to 6.1 or later, drop the Dockerfile's `os` stage, and re-test the transaction-commit check in `src/shared/db/client.ts`.
- [ ] Fix the docs:
  - `X-Request-Id` is missing on `/api/health`, `/api/ready` and the 500 path.
  - `NEXT_PUBLIC_APP_URL` is documented but unused.
  - The README Docker quick start leaves out `.env` and implies HTTP production works, which Secure cookies prevent.
  - The organization settings page claims to change report formatting.

## Decisions for you (recommendations from 2026-11-17)
- [ ] **Organization deletion:**
  - Recommended: deactivate and export first.
  - Then hard-delete after the retention period, using a helper that deletes in dependency order. With that helper, the 37 RESTRICT foreign keys can stay as they are.
  - Changing the keys instead would mean switching them to NO ACTION DEFERRABLE.
- [ ] **Public sign-up:** recommended `REGISTRATION_MODE` set to open, invite or closed, with invite as the production default.
- [ ] **RPO/RTO:** recommended at most 15 minutes of data loss and 4 hours to recover. Confirm with the users.
- [ ] **Period close:** recommended a per-organization "books locked through" date.
- [ ] **Documents:** recommended PDF download and print first, then email.

## Choices made by the implementing agent, to confirm
- [ ] **Cash-flow grouping by account code:** 2500–2999 is financing, 1500–1999 is investing, and everything else is operating.
- [ ] **Unapplied payments:** they sit in AR (1100) or AP (2000). Applying them later posts no journal.
- [ ] **Default tax rate:** applies only to sales documents. Bills take the purchase order's rate.
- [ ] **Reorder level:** set per product and compared with available stock across all warehouses.
- [ ] **Cent rounding:** the new rounding changes purchasing totals compared with the old behaviour. Existing documents are not recomputed.
- [ ] **Dates:** calendar dates are stored as UTC midnight, and "today" follows the organization's time zone. Data entered under the old convention may display a day off.
- [ ] **Number gaps:** deleting a draft purchase order or journal leaves a gap in the document numbers.
- [ ] **No cron:** automatic statuses update when a tenant's documents are read, not on a schedule.
- [ ] **Default price list:** the flag is resynced the next time settings are saved. No data migration was done.

## Choices made in the 2026-11-18 review fixes, to confirm
- [ ] **Inventory reconciliation:** account 1200 is reconciled against the stock values actually posted. Cent drift against quantity × average cost is shown separately. A new "Post valuation adjustment" action (`inventory.valuation.revalue`) clears it against 5100, and manual journals to 1200 stay blocked.
- [ ] **On-account balances:** they can be refunded (`finance.payments.refund`, with a Refund button on the payments page), but there is no write-off action yet.
  - A customer refund posts Dr 1100 / Cr cash.
  - A vendor refund posts Dr cash / Cr 2000.
  - A refunded payment can't be reversed.
- [ ] **Goods received not invoiced (2200):** each purchase-order line is valued by its running total, so 2200 nets to zero. The cent difference posts to 5100 as "Purchase rounding difference". Receipt quantities are rounded to 4 decimals.
- [ ] **Payment application dates:** applications now have an `applied_on` date. It is the payment date when applied with the payment, otherwise the day applied. Existing rows take the payment date (migration `20261118100000`).
- [ ] **Defaults:** settings now own the default warehouse and price list.
  - Inactive records can't become defaults.
  - The default can't be deactivated unless the same change clears it.
  - Migration `20261118090000` aligns existing flags with settings (data only).
- [ ] **Fractional quantities:** a fraction of a unit takes the 1-unit list price.
- [ ] **API invoice tax:** API-created invoices default to the order's tax rate.
- [ ] **Concurrent edits:** draft journals, orders and quotes are edited only while they are still drafts; otherwise the request gets CONFLICT. A lost serializable race returns a retryable 409.

## Choices made in the 2026-12-14 fixes, to confirm
- [ ] **ACCOUNTANT access:** the role can now read customers and vendors (not edit them), so the payments page's pickers work for it.
- [ ] **Retiring customers and vendors:** deactivating or deleting is refused while there is open business:
  - open quotes;
  - orders that are neither cancelled nor invoiced;
  - open invoices or bills;
  - payments with money on account;
  - for vendors, also any purchase order with received but unbilled goods, including cancelled ones.
- [ ] **Zero-total invoices:** issuing posts no journal and marks the invoice PAID. Such an invoice can still be cancelled.
- [ ] **Reversal dates:** a reversal is dated the later of today and the original's date. This applies to payment reversals, cancellations, manual reversals, and shipment and receipt reversals.
- [ ] **Refunds:**
  - A refund can't be dated before its payment; the default date is the later of today and the payment date.
  - An optional `accountId` lets the refund go through another active cash account.
- [ ] **Trial balance:**
  - With a start date, asset, liability and equity rows include earlier activity.
  - Earlier revenue and expenses appear as one "Earnings brought forward" equity row.
- [ ] **Dashboard:**
  - Net sales come from account 4000, and cash collected from receivables in payment, refund and reversal journals, each by journal date.
  - The invoice count is issued minus cancelled in the period, so it can be negative.
- [ ] **Bill numbers:** unique per vendor. `purchasing.bills.getByNumber` now requires `vendorId`, which breaks the API for any external caller.
- [ ] **Errors:**
  - In production, an unexpected error's message is replaced by "Internal server error" and the request id; the full error is still logged.
  - Foreign-key violations (P2003) stay internal errors on purpose.
- [ ] **Serializable writes:** customer and vendor deactivation, quote creation and all quote and order draft edits, and account parent changes now run Serializable. Losing a race returns the retryable 409.
- [ ] **Stock quantities:** stock adjustments, transfers and counts are rounded to 4 decimals, and a quantity that rounds to zero is refused.

## Small
- [ ] **Refund account (UI):** the payments page has no way to choose the refund's cash account. The server accepts `accountId`; until the UI does, refunding a payment whose account was deactivated means reactivating that account.
- [ ] **Inventory valuation rows:** row values are exact (4 decimals), but the reports page formats them to cents, so sub-cent rows can look as if they don't add up to the total.
- [ ] **Report summary cards:** they still skip dates (balance sheet as-of and fiscal-year start, reconciliation and aging as-of).
- [ ] **Vendor notes:** the vendor form has no notes field.
- [ ] **One cent in 2200 from bills:** cancelling a bill that isn't the latest on its purchase-order line and then billing again can leave a cent in 2200. This is the bill-side twin of the receipt item above.
- [ ] **Rate limits:** with `TRUST_PROXY=false` every client is "unknown", so 10 bad logins lock an account for 15 minutes, and 5 bad recoveries block recovery for 30 minutes. The 10,000-key cap also lets a flood of requests evict counters. Edge rate limiting is the fix.
- [ ] **Email enumeration:** login timing reveals whether an email is registered, which registration's "Email already registered" also reveals.
- [ ] **Default checkbox (suspected, not reproduced):** warehouse and price-list edit forms resend "Default". If settings changed the default while the form was open, saving can clear it.
- [ ] Two commit messages give the wrong test counts. dc04df8 says 580 (actual 577) and 81c0ca1 says 703 (actual 702). This is cosmetic, and fixing it would need a history rewrite before pushing.
