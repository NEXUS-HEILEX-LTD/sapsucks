# How SAPSucks keeps the books

This is for the accountant of a company that uses, or wants to use, SAPSucks. It says what each step
posts, which dates it uses, how stock is valued and what the reports include. No accountant has
signed these rules off. Check that they suit the company and its country before real use, and open an
issue if one doesn't.

Everything is kept in one currency per organization. Posted journals are never changed or deleted.
A correction is always a new journal.

## Accounts

A new organization starts with these accounts. The workflows use them by their code. You can add
your own, such as several bank accounts or a detailed list of expenses.

| Code | Account | Used for |
|---|---|---|
| 1000 | Cash and cash equivalents | Payments that name no other account. Cash and bank accounts are the asset accounts whose code starts with 10. |
| 1100 | Accounts receivable | Issued invoices, less credit notes, write-offs and customer payments, including payments on account |
| 1200 | Inventory | Goods on hand at moving-average cost |
| 1300 | Recoverable purchase tax | Tax on vendor bills |
| 2000 | Accounts payable | Vendor bills, less vendor payments, including prepayments |
| 2100 | Sales tax payable | Tax on invoices, less tax on credit notes |
| 2200 | Goods received not invoiced | Goods received until the vendor's bill arrives |
| 3000 | Owner equity | |
| 3900 | Opening balances | The other side of what was [brought over from another system](#moving-in-from-another-system), until you move it to the right equity accounts |
| 4000 | Sales revenue | Invoices less credit notes, without tax |
| 5000 | Cost of goods sold | Goods shipped, less goods returned |
| 5100 | Purchases and operating expense | Stock differences and rounding cents |

An organization that already used 3900 for something else has the next free code after it.

1100, 1200 and 2000 always equal the documents behind them. Manual journals can't use them, and
Finance → Reports → Ledger reconciliation compares both sides.

## What each step posts

| Step | Debit | Credit | Dated |
|---|---|---|---|
| Receive goods | 1200 | 2200 | The received date entered, or today |
| Enter a vendor bill | 2200, and 1300 for tax | 2000 | The bill's issue date |
| Pay a vendor | 2000 | Cash or bank | The payment date entered |
| Ship a sales order | 5000 | 1200 | Today |
| Send an invoice | 1100 | 4000, and 2100 for tax | The day the invoice was created |
| Credit an invoice | 4000, and 2100 for tax | 1100 | The date entered, or today; never before the invoice |
| Take goods back with a credit note | 1200 | 5000 | In the same journal |
| Write off what a customer won't pay | The expense account chosen | 1100 | The date entered, or today; never before the invoice |
| Receive a customer payment | Cash or bank | 1100 | The payment date entered |
| Refund money on a customer's account | 1100 | Cash or bank | The date entered, or today |
| Get a vendor prepayment back | Cash or bank | 2000 | The date entered, or today |
| Count or adjust stock upward | 1200 | 5100 | Today |
| Count or adjust stock downward | 5100 | 1200 | Today |
| Bring stock to its moving-average value | 1200 or 5100 | 5100 or 1200 | Today |
| Bring over an open customer invoice | 1100 | 3900 | The cut-over date |
| Bring over an open vendor bill | 3900 | 2000 | The cut-over date |
| Bring over stock on hand | 1200 | 3900 | The cut-over date |

- Quotes, orders, purchase orders, drafts and stock transfers post nothing.
- Apart from what was brought over from another system, an invoice exists only for a shipped order, and a
  bill only for received goods. Rent, utilities and other expenses are entered as manual journals when
  they are paid.
- A document that totals zero posts nothing. It counts as paid at once and can still be cancelled.

## Stock

Stock is valued at its moving average cost, per product across all warehouses, with four decimals.
Opening stock sets the average, and a receipt or a customer's return changes it; shipments, counts and
transfers don't. The cost of a product can be edited only while there is none in stock.

Values are posted in cents, so the posted total can drift a few cents from quantity times average
cost. The reconciliation report shows the difference, and "Post valuation adjustment" clears it
against 5100.

Account 2200 returns to exactly zero for a purchase-order line once everything received is billed or
its receipts are reversed, in whatever order that happens. Differences of a cent go to 5100.

## Amounts and tax

- Each line is rounded to cents. The subtotal is the sum of the rounded lines, and tax is calculated
  once, on the subtotal. Halves round away from zero.
- A document has one tax rate. The default rate in the organization settings applies to sales
  documents. A bill takes its purchase order's rate, and an invoice its order's.
- Tax on vendor bills is treated as recoverable (1300). If yours isn't, enter bills with a tax rate of
  zero and include the tax in the cost.

## Dates and closing a month

- Dates are calendar days in the organization's time zone, which is in the settings.
- Finance → Close the books locks everything up to a day. Afterwards nothing can be posted on or
  before it, whatever the workflow. Accountants can lock. Only administrators and owners can move the
  lock back, and every change is recorded.
- An invoice keeps the date it was created on, so send drafts before closing the month. Otherwise
  cancel the draft and invoice the order again.
- There is no year-end closing entry. The balance sheet works out the current year's and earlier
  years' earnings from the start of the fiscal year in the settings.

## Corrections

- A reversal is dated today, or on the original's date if that is later, so it never falls into an
  earlier month than what it corrects.
- An invoice or bill can be cancelled while nothing is paid, credited or written off on it. A cancelled
  bill gives its number back, so it can be entered again correctly.
- Later, an invoice is corrected with a **credit note** for some or all of its lines, at the invoiced
  price or a lower one. Each invoiced unit can be credited once. Crediting everything gives exactly the
  invoice's amounts, however it is split. Goods come back at the cost they were shipped at.
- If a credited invoice was already paid, the money becomes available on the customer's account. That
  posts nothing.
- **Writing off** settles what is left of an invoice as an expense. It is neither cash nor lower sales.
  The whole amount, including tax, becomes an expense: the software does not reclaim the tax.
- Credit notes and write-offs can be cancelled, which reverses their journal. A credit note can't be
  cancelled any more once its goods or the released money were used.
- An issued invoice or credit note keeps the company, customer and product details it was sent with, so
  printing it again later shows the same document.
- A shipment can be reversed until the order is delivered or invoiced. A receipt can be reversed until
  its goods are billed or used, starting with the product's latest receipt.
- A payment can be reversed until part of it has been refunded.

## Money on account

A payment can be more than the documents it pays. The rest stays on the customer's or vendor's
account, inside 1100 or 2000, and can later be applied to a document or refunded. Applying it posts
nothing, because the whole payment already passed through 1100 or 2000. It counts from the day it was
applied, so aging reports of earlier days stay as they were.

For a balance sheet you may have to present customers' money on account as a liability, and
prepayments to vendors as an asset.

## Moving in from another system

The cut-over date is the last day in your previous system, best the end of a month. Everything you
bring over is posted on that day, and SAPSucks takes over on the next one.

1. Check the organization settings, such as currency, time zone and fiscal year. Create your warehouses
   and, if products should come with prices, a default price list.
2. Import customers, vendors and products under Administration → Import. Each kind has a template that
   you can fill in with any spreadsheet program. A file is checked first, and imported as a whole or
   not at all.
3. Choose the cut-over date under Finance → Opening balances. That page lists the remaining steps and
   shows how far you are.
4. Bring over the open customer invoices, the open vendor bills and the stock on hand, one by one or
   from a spreadsheet.
5. Enter every other balance with manual journals against 3900, dated on the cut-over date: bank
   accounts, equipment, loans, taxes owed.
6. Compare the trial balance on the page with that of your previous system. Apart from equity, every
   account should have the same balance.
7. Move what is left on 3900 to equity accounts, such as retained earnings. The page says how much it
   is and which side to debit: 3900, if the company owned more than it owed.
8. Close the books through the cut-over date.

What you should know about it:

- An opening invoice or bill is one amount: what was open at the end of the cut-over date, with its
  original number and dates. Its sale and its tax were reported from your previous system, so it isn't
  in revenue, the sales summary or the tax summary.
- It is paid, written off and cancelled like any other, from the cut-over date on. Its lines were not
  brought over, so it can't be credited or printed here.
- Opening stock has to be the first thing entered for a product. It is posted in cents per product and
  warehouse.
- What was entered by mistake can be undone until something depends on it, such as a payment or a
  shipment. Undoing it, or cancelling the invoice or bill, is dated on the cut-over date too, so the
  balances of that day are right afterwards. Once that day is closed, a cancellation is dated today, and
  stock is corrected with an adjustment.
- If you switch within a fiscal year, you can also bring over its revenue and expenses so far with a
  journal against 3900. Otherwise they are part of what you move to equity, and the income statement
  begins after the cut-over date.
- There is no import for money that customers paid in advance, or that you paid to vendors. Record it
  as a payment on account on the cut-over date, and take it off the bank account again with a journal:
  for customers debit 3900 and credit the bank, for vendors the other way round.

## Reports

- **Trial balance:** balances at the end date. With a start date, it also shows earlier revenue and
  expenses as one line, "Earnings brought forward".
- **Cash flow:** every change of a cash or bank account, grouped by the account on the other side.
  Equity accounts and liabilities 2500–2999 are financing, assets 1500–1999 are investing, and
  everything else is operating. Money brought over with a journal against 3900 is no flow: a
  period that includes the cut-over date counts it as cash at the start.
- **Aging:** what was open on any past day, by days past due. Credit notes and write-offs count from
  their date, and reversals and cancellations from the day they were made. Opening invoices and bills
  count from the cut-over date, by their own due dates.
- **Tax summary:** tax on invoices, credit notes and bills by rate, by their posting dates, plus tax
  posted by manual journals.
- **Dashboard:** net sales come from 4000 and cash collected from customer payments and refunds, both
  by journal date.

## Numbers

Quotes, orders, invoices, credit notes, purchase orders and journals are numbered in sequence without
reuse. Invoices and credit notes can't be deleted, only cancelled, so their numbers have no gaps. Deleting
a draft purchase order or draft journal leaves a gap.

Opening invoices keep the numbers they had and use up none of these. If the old numbers look like the new
ones, choose another invoice prefix in the organization settings before you write new invoices.

## What it can't do yet

Plan around these, or wait for them:

- one currency and one tax rate per document; no tax by line or region;
- no bills without a purchase order, and no invoice lines for freight or services (a product with a
  cost of zero and a large stock works as a substitute);
- no partial shipments: an order ships as a whole;
- no returns to vendors after billing;
- no bank reconciliation;
- documents aren't sent by email; print them or save them as PDF.
