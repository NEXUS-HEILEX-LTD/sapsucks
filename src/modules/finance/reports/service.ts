import type { AccountType, Prisma } from '@prisma/client';
import type { TransactionClient } from '@/shared/db/erp';
import { roundMoney, sumDecimals, toDecimal, type Decimal } from '@/shared/money';
import {
  addDays,
  businessDate,
  calendarDay,
  endOfDay,
  fiscalYearStart,
  organizationFiscalYearStartMonth,
  organizationTimeZone,
} from '@/shared/business-date';
import { findOpeningAccount } from '@/modules/finance/opening-balances/cut-over';
import { inventoryValuation } from '@/modules/inventory/valuation';

interface DateRange {
  fromDate?: Date;
  toDate?: Date;
}

function normalBalance(type: AccountType, debit: Decimal, credit: Decimal): Decimal {
  return ['ASSET', 'EXPENSE'].includes(type) ? debit.minus(credit) : credit.minus(debit);
}

const LEDGER_STATUSES: Array<'POSTED' | 'REVERSED'> = ['POSTED', 'REVERSED'];

function dateFilter(range: DateRange): { date?: { gte?: Date; lte?: Date } } {
  return range.fromDate || range.toDate
    ? { date: { ...(range.fromDate ? { gte: range.fromDate } : {}), ...(range.toDate ? { lte: range.toDate } : {}) } }
    : {};
}

export type CashFlowActivity = 'OPERATING' | 'INVESTING' | 'FINANCING';

const CASH_FLOW_LABELS: Record<CashFlowActivity, string> = {
  OPERATING: 'Operating activities',
  INVESTING: 'Investing activities',
  FINANCING: 'Financing activities',
};

/**
 * Classifies the counterpart of a cash movement by the chart-of-accounts convention the seeded
 * chart follows: equity and long-term liabilities (2500-2999) are financing, non-current assets
 * (1500-1999) are investing, and everything else (revenue, expenses, receivables, inventory,
 * payables, tax) is operating.
 */
export function cashFlowActivity(account: { code: string; type: AccountType }): CashFlowActivity {
  const code = Number.parseInt(account.code, 10);
  if (account.type === 'EQUITY') return 'FINANCING';
  if (account.type === 'LIABILITY' && code >= 2500 && code < 3000) return 'FINANCING';
  if (account.type === 'ASSET' && code >= 1500 && code < 2000) return 'INVESTING';
  return 'OPERATING';
}

/** Control accounts reconciled against their sub-ledgers. */
const RECONCILED_ACCOUNTS = ['1100', '1200', '2000'] as const;

/**
 * Reports put the results of several queries side by side. Give them a client that reads one
 * snapshot of the database (readSnapshot), or a posting committed between two queries makes the
 * figures disagree.
 */
export class ReportsService {
  constructor(private readonly client: TransactionClient) {}

  /**
   * Debit, credit and normal balance of every account (including inactive ones, whose history must
   * stay visible) for posted and reversed journals in the range. The sums are aggregated in the
   * database per account rather than by loading every journal line.
   */
  async trialBalance(orgId: string, range: DateRange) {
    const [accounts, sums] = await Promise.all([
      this.client.finAccount.findMany({
        where: { orgId },
        orderBy: { code: 'asc' },
        select: { id: true, code: true, name: true, type: true },
      }),
      this.client.finJournalLine.groupBy({
        by: ['accountId'],
        where: { account: { orgId }, journal: { orgId, status: { in: LEDGER_STATUSES }, ...dateFilter(range) } },
        _sum: { debit: true, credit: true },
      }),
    ]);
    const sumsByAccount = new Map(sums.map((group) => [group.accountId, group._sum]));
    const rows = accounts.map((account) => {
      const debit = toDecimal(sumsByAccount.get(account.id)?.debit);
      const credit = toDecimal(sumsByAccount.get(account.id)?.credit);
      return { id: account.id, code: account.code, name: account.name, type: account.type, debit, credit, balance: normalBalance(account.type, debit, credit) };
    });
    return {
      range,
      rows,
      totalDebit: sumDecimals(rows.map((row) => row.debit)),
      totalCredit: sumDecimals(rows.map((row) => row.credit)),
    };
  }

  /**
   * The trial balance report. Asset, liability and equity accounts include their activity before
   * the range, so they show balances (as on the balance sheet); revenue and expense accounts show
   * the range only, and their activity before it is brought forward as one equity row, as the
   * balance sheet splits earnings at the fiscal-year start. Debits and credits still foot.
   */
  async trialBalanceReport(orgId: string, range: DateRange) {
    const [period, before] = await Promise.all([
      this.trialBalance(orgId, range),
      range.fromDate
        ? this.client.finJournalLine.groupBy({
            by: ['accountId'],
            where: { account: { orgId }, journal: { orgId, status: { in: LEDGER_STATUSES }, date: { lt: range.fromDate } } },
            _sum: { debit: true, credit: true },
          })
        : Promise.resolve([]),
    ]);
    const beforeByAccount = new Map(before.map((group) => [group.accountId, group._sum]));
    const broughtForward = { debit: toDecimal(0), credit: toDecimal(0) };
    const rows: Array<Omit<(typeof period.rows)[number], 'id'> & { id: string | null }> = period.rows.map((row) => {
      const debit = toDecimal(beforeByAccount.get(row.id)?.debit);
      const credit = toDecimal(beforeByAccount.get(row.id)?.credit);
      if (row.type === 'REVENUE' || row.type === 'EXPENSE') {
        broughtForward.debit = broughtForward.debit.plus(debit);
        broughtForward.credit = broughtForward.credit.plus(credit);
        return row;
      }
      const totalDebit = row.debit.plus(debit);
      const totalCredit = row.credit.plus(credit);
      return { ...row, debit: totalDebit, credit: totalCredit, balance: normalBalance(row.type, totalDebit, totalCredit) };
    });
    if (range.fromDate) {
      // After the equity accounts: revenue less expenses before the range.
      rows.splice(rows.findLastIndex((row) => row.type === 'EQUITY') + 1, 0, {
        id: null,
        code: '',
        name: 'Earnings brought forward',
        type: 'EQUITY',
        ...broughtForward,
        balance: normalBalance('EQUITY', broughtForward.debit, broughtForward.credit),
      });
    }
    return {
      range,
      rows,
      totalDebit: sumDecimals(rows.map((row) => row.debit)),
      totalCredit: sumDecimals(rows.map((row) => row.credit)),
    };
  }

  /**
   * The lines of one account in the range, in posting order, with a running balance that starts
   * from the account's balance before the range.
   */
  async generalLedger(orgId: string, accountId: string, range: DateRange) {
    const account = await this.client.finAccount.findFirst({ where: { id: accountId, orgId } });
    if (!account) return null;
    const [lines, before] = await Promise.all([
      this.client.finJournalLine.findMany({
        where: { accountId, journal: { orgId, status: { in: LEDGER_STATUSES }, ...dateFilter(range) } },
        include: { journal: true },
        // Journals posted together share their creation time.
        orderBy: [
          { journal: { date: 'asc' } },
          { journal: { createdAt: 'asc' } },
          { journal: { journalNumber: 'asc' } },
          { lineNumber: 'asc' },
        ],
      }),
      range.fromDate
        ? this.client.finJournalLine.aggregate({
            where: { accountId, journal: { orgId, status: { in: LEDGER_STATUSES }, date: { lt: range.fromDate } } },
            _sum: { debit: true, credit: true },
          })
        : Promise.resolve({ _sum: { debit: null, credit: null } }),
    ]);
    const openingBalance = normalBalance(account.type, toDecimal(before._sum.debit), toDecimal(before._sum.credit));
    let runningBalance = openingBalance;
    const rows = lines.map((line) => {
      runningBalance = runningBalance.plus(normalBalance(account.type, line.debit, line.credit));
      return { ...line, runningBalance };
    });
    return { account, range, openingBalance, closingBalance: runningBalance, rows };
  }

  /**
   * Assets, liabilities and equity as of a date. Revenue less expenses is split at the start of the
   * fiscal year containing that date (Organization settings): earlier years are retained earnings,
   * the year so far is current-year earnings.
   */
  async balanceSheet(orgId: string, asOf?: Date) {
    const organization = await this.client.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
    const settings = organization?.settings ?? null;
    // Journal dates are calendar days: by default the balance sheet includes all of the
    // organization's current day.
    const asOfDay = asOf ? calendarDay(asOf) : businessDate(new Date(), organizationTimeZone(settings));
    const cutoff = asOf ?? endOfDay(asOfDay);
    const yearStart = fiscalYearStart(asOfDay, organizationFiscalYearStartMonth(settings));
    const [trial, priorYears] = await Promise.all([
      this.trialBalance(orgId, { toDate: cutoff }),
      this.trialBalance(orgId, { toDate: addDays(yearStart, -1) }),
    ]);
    const groups = { assets: [], liabilities: [], equity: [] } as Record<'assets' | 'liabilities' | 'equity', typeof trial.rows>;
    for (const row of trial.rows) {
      if (row.type === 'ASSET') groups.assets.push(row);
      if (row.type === 'LIABILITY') groups.liabilities.push(row);
      if (row.type === 'EQUITY') groups.equity.push(row);
    }
    const earnings = (rows: typeof trial.rows) =>
      sumDecimals(rows.filter((row) => row.type === 'REVENUE').map((row) => row.balance))
        .minus(sumDecimals(rows.filter((row) => row.type === 'EXPENSE').map((row) => row.balance)));
    const retainedEarnings = earnings(priorYears.rows);
    const currentYearEarnings = earnings(trial.rows).minus(retainedEarnings);
    return {
      asOf: cutoff,
      fiscalYearStart: yearStart,
      ...groups,
      retainedEarnings,
      currentYearEarnings,
      totalAssets: sumDecimals(groups.assets.map((row) => row.balance)),
      totalLiabilities: sumDecimals(groups.liabilities.map((row) => row.balance)),
      totalEquity: sumDecimals(groups.equity.map((row) => row.balance))
        .plus(retainedEarnings)
        .plus(currentYearEarnings),
    };
  }

  async incomeStatement(orgId: string, range: DateRange) {
    const trial = await this.trialBalance(orgId, range);
    const revenue = trial.rows.filter((row) => row.type === 'REVENUE');
    const expenses = trial.rows.filter((row) => row.type === 'EXPENSE');
    const totalRevenue = sumDecimals(revenue.map((row) => row.balance));
    const totalExpenses = sumDecimals(expenses.map((row) => row.balance));
    return { range, revenue, expenses, totalRevenue, totalExpenses, netIncome: totalRevenue.minus(totalExpenses) };
  }

  /**
   * Cash flow by activity (direct method from the ledger). For every posted journal in the period
   * that touches a cash account (asset accounts coded 10xx), each non-cash line contributes
   * credit - debit to the activity of its account; in a balanced journal those contributions sum
   * to the cash movement. Transfers between cash accounts contribute nothing.
   *
   * A journal against the account for opening balances brings over what there was in a previous
   * system, such as the money in the bank. That is opening cash, whenever it was, and not a flow.
   */
  async cashFlow(orgId: string, range: DateRange) {
    const cashAccounts = await this.client.finAccount.findMany({
      where: { orgId, type: 'ASSET', code: { startsWith: '10' } },
      select: { id: true },
    });
    const cashIds = cashAccounts.map((account) => account.id);
    const openingAccount = await findOpeningAccount(this.client, orgId);
    const broughtOver: Prisma.FinJournalWhereInput = { lines: { some: { accountId: openingAccount?.id ?? '' } } };
    const periodJournals: Prisma.FinJournalWhereInput = { orgId, status: { in: LEDGER_STATUSES }, ...dateFilter(range) };
    const [counterparts, cashMovement, opening, cashBroughtOver] = await Promise.all([
      this.client.finJournalLine.groupBy({
        by: ['accountId'],
        where: {
          accountId: { notIn: cashIds },
          journal: { ...periodJournals, lines: { some: { accountId: { in: cashIds } } }, NOT: broughtOver },
        },
        _sum: { debit: true, credit: true },
      }),
      this.client.finJournalLine.aggregate({
        where: { accountId: { in: cashIds }, journal: periodJournals },
        _sum: { debit: true, credit: true },
      }),
      range.fromDate
        ? this.client.finJournalLine.aggregate({
            where: {
              accountId: { in: cashIds },
              journal: { orgId, status: { in: LEDGER_STATUSES }, date: { lt: range.fromDate } },
            },
            _sum: { debit: true, credit: true },
          })
        : Promise.resolve({ _sum: { debit: null, credit: null } }),
      this.client.finJournalLine.aggregate({
        where: { accountId: { in: cashIds }, journal: { ...periodJournals, ...broughtOver } },
        _sum: { debit: true, credit: true },
      }),
    ]);
    const accounts = counterparts.length
      ? await this.client.finAccount.findMany({
          where: { orgId, id: { in: counterparts.map((group) => group.accountId) } },
          select: { id: true, code: true, name: true, type: true },
        })
      : [];
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const sections = (Object.keys(CASH_FLOW_LABELS) as CashFlowActivity[]).map((activity) => {
      const lines = counterparts
        .map((group) => {
          const account = accountById.get(group.accountId);
          return account
            ? {
                accountId: account.id,
                code: account.code,
                name: account.name,
                activity: cashFlowActivity(account),
                amount: toDecimal(group._sum.credit).minus(toDecimal(group._sum.debit)),
              }
            : null;
        })
        .filter((line): line is NonNullable<typeof line> => line !== null && line.activity === activity && !line.amount.isZero())
        .sort((a, b) => a.code.localeCompare(b.code));
      return { activity, label: CASH_FLOW_LABELS[activity], total: sumDecimals(lines.map((line) => line.amount)), lines };
    });
    const total = (activity: CashFlowActivity) => sections.find((section) => section.activity === activity)!.total;
    const cash = ({ _sum }: typeof cashMovement) => toDecimal(_sum.debit).minus(toDecimal(_sum.credit));
    const openingCash = cash(opening).plus(cash(cashBroughtOver));
    const cashChange = cash(cashMovement).minus(cash(cashBroughtOver));
    return {
      range,
      sections,
      operatingCashFlow: total('OPERATING'),
      investingCashFlow: total('INVESTING'),
      financingCashFlow: total('FINANCING'),
      netCashFlow: sumDecimals(sections.map((section) => section.total)),
      openingCash,
      closingCash: openingCash.plus(cashChange),
    };
  }

  /**
   * Control accounts against their sub-ledgers, as of now: receivables (1100) against open invoice
   * balances less unapplied customer payments, payables (2000) against open bill balances less
   * unapplied vendor payments, and inventory (1200) against on-hand quantity at moving-average cost.
   */
  async reconciliation(orgId: string) {
    const asOf = new Date();
    const accounts = await this.client.finAccount.findMany({
      where: { orgId, code: { in: [...RECONCILED_ACCOUNTS] } },
      select: { id: true, code: true, name: true, type: true },
    });
    const [
      ledger,
      openReceivables,
      openPayables,
      receipts,
      receiptApplications,
      vendorPayments,
      vendorApplications,
      valuation,
      customerRefunds,
      vendorRefunds,
    ] =
      await Promise.all([
        this.client.finJournalLine.groupBy({
          by: ['accountId'],
          where: {
            accountId: { in: accounts.map((account) => account.id) },
            journal: { orgId, status: { in: LEDGER_STATUSES } },
          },
          _sum: { debit: true, credit: true },
        }),
        this.client.finArEntry.aggregate({ where: { orgId }, _sum: { balance: true } }),
        this.client.finApEntry.aggregate({ where: { orgId }, _sum: { balance: true } }),
        this.client.finPayment.aggregate({ where: { orgId, type: 'CUSTOMER_PAYMENT', reversedAt: null }, _sum: { amount: true } }),
        this.client.finPaymentApplication.aggregate({
          where: { payment: { orgId, type: 'CUSTOMER_PAYMENT', reversedAt: null } },
          _sum: { amount: true },
        }),
        this.client.finPayment.aggregate({ where: { orgId, type: 'VENDOR_PAYMENT', reversedAt: null }, _sum: { amount: true } }),
        this.client.finPaymentApplication.aggregate({
          where: { payment: { orgId, type: 'VENDOR_PAYMENT', reversedAt: null } },
          _sum: { amount: true },
        }),
        inventoryValuation(this.client, orgId),
        this.client.finPaymentRefund.aggregate({
          where: { orgId, payment: { type: 'CUSTOMER_PAYMENT', reversedAt: null } },
          _sum: { amount: true },
        }),
        this.client.finPaymentRefund.aggregate({
          where: { orgId, payment: { type: 'VENDOR_PAYMENT', reversedAt: null } },
          _sum: { amount: true },
        }),
      ]);
    const ledgerBalance = (code: string) => {
      const account = accounts.find((candidate) => candidate.code === code);
      const sums = account ? ledger.find((group) => group.accountId === account.id)?._sum : undefined;
      return account
        ? normalBalance(account.type, toDecimal(sums?.debit), toDecimal(sums?.credit))
        : toDecimal(0);
    };
    // Unapplied amounts are what is still on account: not applied to documents and not refunded.
    const unappliedReceipts = toDecimal(receipts._sum.amount)
      .minus(toDecimal(receiptApplications._sum.amount))
      .minus(toDecimal(customerRefunds._sum.amount));
    const unappliedVendorPayments = toDecimal(vendorPayments._sum.amount)
      .minus(toDecimal(vendorApplications._sum.amount))
      .minus(toDecimal(vendorRefunds._sum.amount));
    const subledgers: Record<(typeof RECONCILED_ACCOUNTS)[number], { label: string; balance: Decimal }> = {
      '1100': {
        label: 'Open invoice balances less unapplied customer payments',
        balance: toDecimal(openReceivables._sum.balance).minus(unappliedReceipts),
      },
      '1200': {
        label: 'Values posted for receipts, shipments, returns, stock adjustments and revaluations',
        balance: valuation.postedValue,
      },
      '2000': {
        label: 'Open bill balances less unapplied vendor payments',
        balance: toDecimal(openPayables._sum.balance).minus(unappliedVendorPayments),
      },
    };
    const rows = RECONCILED_ACCOUNTS.map((code) => {
      const ledgerAmount = ledgerBalance(code);
      const subledger = subledgers[code];
      const difference = ledgerAmount.minus(subledger.balance);
      return {
        code,
        name: accounts.find((account) => account.code === code)?.name ?? code,
        subledger: subledger.label,
        ledgerBalance: ledgerAmount,
        subledgerBalance: subledger.balance,
        difference,
        status: difference.isZero() ? 'BALANCED' : 'OUT_OF_BALANCE',
      };
    });
    return {
      asOf,
      rows,
      mismatches: rows.filter((row) => !row.difference.isZero()).length,
      openReceivables: toDecimal(openReceivables._sum.balance),
      unappliedReceipts,
      openPayables: toDecimal(openPayables._sum.balance),
      unappliedVendorPayments,
      // Posted stock values drift by cents from on-hand quantity at moving-average cost (values
      // are posted in cents, costs have four decimals); an inventory valuation adjustment clears it.
      stockValue: valuation.stockValue,
      inventoryValuationDifference: valuation.difference,
    };
  }

  /**
   * Revenue and tax of the period from the ledger, with the invoices and credit notes dated in it.
   * Credit notes reduce both in their own period, not in that of their invoice.
   */
  async salesSummary(orgId: string, range: DateRange) {
    const [invoices, creditNotes, ledgerLines] = await Promise.all([
      this.client.salesInvoice.findMany({
        where: {
          orgId,
          // Cancellation is a new-period reversal; it does not erase the
          // original issued document from its historical reporting period.
          status: { not: 'DRAFT' },
          // Invoices brought over from another system were sales there.
          openingDate: null,
          ...(range.fromDate || range.toDate
            ? { issueDate: { ...(range.fromDate ? { gte: range.fromDate } : {}), ...(range.toDate ? { lte: range.toDate } : {}) } }
            : {}),
        },
        select: {
          id: true,
          invoiceNumber: true,
          issueDate: true,
          dueDate: true,
          status: true,
          subtotal: true,
          taxAmount: true,
          total: true,
          paidAmount: true,
          currency: true,
          customer: { select: { id: true, name: true } },
        },
        orderBy: { issueDate: 'asc' },
      }),
      // Like an invoice, a cancelled credit note stays in its period, and its cancellation is a
      // reversal in a later one.
      this.client.salesCreditNote.findMany({
        where: { orgId, ...dateFilter(range) },
        select: {
          id: true,
          creditNoteNumber: true,
          date: true,
          status: true,
          subtotal: true,
          taxAmount: true,
          total: true,
          currency: true,
          customer: { select: { id: true, name: true } },
        },
        orderBy: [{ date: 'asc' }, { creditNoteNumber: 'asc' }],
      }),
      // Revenue and tax come from the period's ledger activity, summed in the database.
      this.client.finJournalLine.groupBy({
        by: ['accountId'],
        where: {
          account: { orgId, code: { in: ['4000', '2100'] } },
          journal: { orgId, status: { in: LEDGER_STATUSES }, ...dateFilter(range) },
        },
        _sum: { debit: true, credit: true },
      }),
    ]);
    const salesAccounts = ledgerLines.length
      ? await this.client.finAccount.findMany({
          where: { orgId, id: { in: ledgerLines.map((group) => group.accountId) } },
          select: { id: true, code: true },
        })
      : [];
    const creditBalance = (code: string) => {
      const account = salesAccounts.find((candidate) => candidate.code === code);
      const sums = ledgerLines.find((group) => group.accountId === account?.id)?._sum;
      return toDecimal(sums?.credit).minus(toDecimal(sums?.debit));
    };
    const revenue = creditBalance('4000');
    const tax = creditBalance('2100');
    return {
      range,
      invoiceCount: invoices.length,
      creditNoteCount: creditNotes.length,
      subtotal: revenue,
      tax,
      revenue,
      paid: sumDecimals(invoices.map((invoice) => invoice.paidAmount)),
      invoices,
      creditNotes,
    };
  }

  /**
   * On-hand stock rows (zero quantities omitted) valued at moving-average cost. Row values are
   * exact (quantity x cost, unrounded) and the total is their sum rounded once to cents, as in
   * reconciliation, the valuation adjustment and the dashboard: rounding each row first could
   * total cents more or less than those figures.
   */
  async inventoryValuation(orgId: string) {
    const stock = await this.client.invStock.findMany({
      where: { orgId, quantity: { gt: 0 } },
      select: {
        id: true,
        quantity: true,
        reserved: true,
        available: true,
        product: { select: { id: true, sku: true, name: true, cost: true } },
        warehouse: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ product: { name: 'asc' } }, { warehouse: { name: 'asc' } }],
    });
    const rows = stock.map((row) => ({
      ...row,
      value: row.quantity.times(row.product.cost),
    }));
    return { rows, totalValue: roundMoney(sumDecimals(rows.map((row) => row.value))) };
  }

  /**
   * Output tax (2100) and input tax (1300) for the period from the ledger, with detail by rate.
   * Each invoice or bill posted in the period counts at its tax rate, and each credit note counts
   * negatively at that of its invoice. A cancellation in the period (a reversal journal) counts the
   * other way round. Tax posted by other journals (manual adjustments) is shown as its own line, so
   * the detail always adds up to the ledger totals.
   */
  async taxSummary(orgId: string, range: DateRange) {
    const periodJournals: Prisma.FinJournalWhereInput = { orgId, status: { in: LEDGER_STATUSES }, ...dateFilter(range) };
    const documentTypes = ['SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_BILL'];
    const [ledger, journals] = await Promise.all([
      this.client.finJournalLine.groupBy({
        by: ['accountId'],
        where: { account: { orgId, code: { in: ['2100', '1300'] } }, journal: periodJournals },
        _sum: { debit: true, credit: true },
      }),
      this.client.finJournal.findMany({
        where: {
          ...periodJournals,
          OR: [
            { referenceType: { in: documentTypes } },
            { reversalOf: { referenceType: { in: documentTypes } } },
          ],
        },
        select: {
          referenceType: true,
          referenceId: true,
          reversalOf: { select: { referenceType: true, referenceId: true } },
        },
      }),
    ]);
    const taxAccounts = await this.client.finAccount.findMany({
      where: { orgId, code: { in: ['2100', '1300'] } },
      select: { id: true, code: true },
    });
    const ledgerSum = (code: string) => {
      const account = taxAccounts.find((candidate) => candidate.code === code);
      return ledger.find((group) => group.accountId === account?.id)?._sum;
    };
    const outputTax = toDecimal(ledgerSum('2100')?.credit).minus(toDecimal(ledgerSum('2100')?.debit));
    const inputTax = toDecimal(ledgerSum('1300')?.debit).minus(toDecimal(ledgerSum('1300')?.credit));

    const postings = journals.map((journal) => {
      const source = journal.reversalOf ?? journal;
      const type = source.referenceType as 'SALES_INVOICE' | 'SALES_CREDIT_NOTE' | 'PURCHASE_BILL';
      const sign = type === 'SALES_CREDIT_NOTE' ? -1 : 1;
      return { type, documentId: source.referenceId!, sign: journal.reversalOf ? -sign : sign };
    });
    const idsOf = (type: string) => [...new Set(postings.filter((posting) => posting.type === type).map((posting) => posting.documentId))];
    const [invoices, creditNotes, bills] = await Promise.all([
      this.client.salesInvoice.findMany({
        where: { orgId, id: { in: idsOf('SALES_INVOICE') } },
        select: { id: true, taxRate: true, subtotal: true, taxAmount: true },
      }),
      // One that only takes free goods back has a journal, but no sales or tax.
      this.client.salesCreditNote.findMany({
        where: { orgId, id: { in: idsOf('SALES_CREDIT_NOTE') }, total: { gt: 0 } },
        select: { id: true, taxRate: true, subtotal: true, taxAmount: true },
      }),
      this.client.purBill.findMany({
        where: { orgId, id: { in: idsOf('PURCHASE_BILL') } },
        select: { id: true, taxRate: true, subtotal: true, taxAmount: true },
      }),
    ]);
    const documents = new Map([...invoices, ...creditNotes, ...bills].map((document) => [document.id, document]));
    const groups = new Map<string, {
      direction: 'OUTPUT' | 'INPUT';
      taxRate: Decimal | null;
      taxableAmount: Decimal;
      taxAmount: Decimal;
      postings: number;
    }>();
    for (const posting of postings) {
      const document = documents.get(posting.documentId);
      if (!document) continue;
      const direction = posting.type === 'PURCHASE_BILL' ? 'INPUT' : 'OUTPUT';
      const key = `${direction}:${document.taxRate.toString()}`;
      const group = groups.get(key) ?? {
        direction,
        taxRate: document.taxRate,
        taxableAmount: toDecimal(0),
        taxAmount: toDecimal(0),
        postings: 0,
      };
      group.taxableAmount = group.taxableAmount.plus(document.subtotal.times(posting.sign));
      group.taxAmount = group.taxAmount.plus(document.taxAmount.times(posting.sign));
      group.postings += 1;
      groups.set(key, group);
    }
    const rates = [...groups.values()].sort((a, b) =>
      a.direction === b.direction
        ? toDecimal(a.taxRate).comparedTo(toDecimal(b.taxRate))
        : a.direction === 'OUTPUT' ? -1 : 1
    );
    for (const [direction, ledgerTotal] of [['OUTPUT', outputTax], ['INPUT', inputTax]] as const) {
      const documented = sumDecimals(rates.filter((rate) => rate.direction === direction).map((rate) => rate.taxAmount));
      const other = ledgerTotal.minus(documented);
      if (!other.isZero()) {
        rates.push({ direction, taxRate: null, taxableAmount: toDecimal(0), taxAmount: other, postings: 0 });
      }
    }
    return { range, outputTax, inputTax, netTaxPayable: outputTax.minus(inputTax), rates };
  }
}
