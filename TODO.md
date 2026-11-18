# sapsucks: remaining work

Updated 2026-11-18. The local branch `claude/fixes-2026-11-16` (not pushed) has 48 commits:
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

On that branch, 702 tests pass, including the database integration tests. Lint, typecheck and build pass, and the migrations show no drift.

## Verify
- [ ] Push and let CI run the Docker targets, `compose up --wait`, `/api/ready` and `pnpm audit`. CI has never run on this branch, and pushing needs your OK.
- [ ] Check the running UI in a browser.
- [ ] Add an HTTPS browser smoke test covering recovery-code capture, owner recovery, login, refresh, logout and one ERP flow. No Playwright or Cypress is set up.
- [ ] Widen the two-tenant isolation tests with more database-backed cases: quotes, journals, adjustments, receipt reversal, pricing, admin, dashboard and reports.
- [x] Code review of `src/modules`: all 15 findings reproduced and fixed on 2026-11-18.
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

## Small
- [ ] Two commit messages give the wrong test counts. dc04df8 says 580 (actual 577) and 81c0ca1 says 703 (actual 702). This is cosmetic, and fixing it would need a history rewrite before pushing.
