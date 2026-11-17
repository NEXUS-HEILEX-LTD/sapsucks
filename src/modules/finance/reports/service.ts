import type { AccountType } from '@prisma/client';
import { db } from '@/shared/db/client';
import { roundMoney, sumDecimals, toDecimal, type Decimal } from '@/shared/money';
import { ReceivablesService } from '@/modules/finance/receivables/service';
import { PayablesService } from '@/modules/finance/payables/service';

interface DateRange {
  fromDate?: Date;
  toDate?: Date;
}

function normalBalance(type: AccountType, debit: Decimal, credit: Decimal): Decimal {
  return ['ASSET', 'EXPENSE'].includes(type) ? debit.minus(credit) : credit.minus(debit);
}

export class ReportsService {
  async trialBalance(orgId: string, range: DateRange) {
    const accounts = await db.finAccount.findMany({
      // Historical activity must remain visible after an account is deactivated.
      where: { orgId },
      orderBy: { code: 'asc' },
      include: {
        journalLines: {
          where: {
            journal: {
              orgId,
              status: { in: ['POSTED', 'REVERSED'] },
              ...(range.fromDate || range.toDate
                ? { date: { ...(range.fromDate ? { gte: range.fromDate } : {}), ...(range.toDate ? { lte: range.toDate } : {}) } }
                : {}),
            },
          },
        },
      },
    });
    const rows = accounts.map((account) => {
      const debit = sumDecimals(account.journalLines.map((line) => line.debit));
      const credit = sumDecimals(account.journalLines.map((line) => line.credit));
      return { id: account.id, code: account.code, name: account.name, type: account.type, debit, credit, balance: normalBalance(account.type, debit, credit) };
    });
    return {
      range,
      rows,
      totalDebit: sumDecimals(rows.map((row) => row.debit)),
      totalCredit: sumDecimals(rows.map((row) => row.credit)),
    };
  }

  async generalLedger(orgId: string, accountId: string, range: DateRange) {
    const account = await db.finAccount.findFirst({ where: { id: accountId, orgId } });
    if (!account) return null;
    const lines = await db.finJournalLine.findMany({
      where: {
        accountId,
        journal: {
          orgId,
          status: { in: ['POSTED', 'REVERSED'] },
          ...(range.fromDate || range.toDate
            ? { date: { ...(range.fromDate ? { gte: range.fromDate } : {}), ...(range.toDate ? { lte: range.toDate } : {}) } }
            : {}),
        },
      },
      include: { journal: true },
      orderBy: [{ journal: { date: 'asc' } }, { lineNumber: 'asc' }],
    });
    let runningBalance = toDecimal(0);
    return {
      account,
      range,
      rows: lines.map((line) => {
        runningBalance = runningBalance.plus(normalBalance(account.type, line.debit, line.credit));
        return { ...line, runningBalance };
      }),
    };
  }

  async balanceSheet(orgId: string, asOf = new Date()) {
    const trial = await this.trialBalance(orgId, { toDate: asOf });
    const groups = { assets: [], liabilities: [], equity: [] } as Record<'assets' | 'liabilities' | 'equity', typeof trial.rows>;
    for (const row of trial.rows) {
      if (row.type === 'ASSET') groups.assets.push(row);
      if (row.type === 'LIABILITY') groups.liabilities.push(row);
      if (row.type === 'EQUITY') groups.equity.push(row);
    }
    const revenue = sumDecimals(trial.rows.filter((row) => row.type === 'REVENUE').map((row) => row.balance));
    const expense = sumDecimals(trial.rows.filter((row) => row.type === 'EXPENSE').map((row) => row.balance));
    const retainedEarnings = revenue.minus(expense);
    return {
      asOf,
      ...groups,
      retainedEarnings,
      totalAssets: sumDecimals(groups.assets.map((row) => row.balance)),
      totalLiabilities: sumDecimals(groups.liabilities.map((row) => row.balance)),
      totalEquity: sumDecimals(groups.equity.map((row) => row.balance)).plus(retainedEarnings),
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

  async cashFlow(orgId: string, range: DateRange) {
    const cashAccounts = await db.finAccount.findMany({ where: { orgId, type: 'ASSET', code: { startsWith: '10' } } });
    const rows = await Promise.all(cashAccounts.map((account) => this.generalLedger(orgId, account.id, range)));
    const netCashFlow = sumDecimals(
      rows.flatMap((row) => row?.rows ?? []).map((row) => row.debit.minus(row.credit))
    );
    return { range, accounts: rows.filter(Boolean), netCashFlow };
  }

  async salesSummary(orgId: string, range: DateRange) {
    const [invoices, ledgerLines] = await Promise.all([
      db.salesInvoice.findMany({
        where: {
          orgId,
          // Cancellation is a new-period reversal; it does not erase the
          // original issued document from its historical reporting period.
          status: { not: 'DRAFT' },
          ...(range.fromDate || range.toDate
            ? { issueDate: { ...(range.fromDate ? { gte: range.fromDate } : {}), ...(range.toDate ? { lte: range.toDate } : {}) } }
            : {}),
        },
        include: { customer: true },
        orderBy: { issueDate: 'asc' },
      }),
      db.finJournalLine.findMany({
        where: {
          account: { orgId, code: { in: ['4000', '2100'] } },
          journal: {
            orgId,
            status: { in: ['POSTED', 'REVERSED'] },
            ...(range.fromDate || range.toDate
              ? { date: { ...(range.fromDate ? { gte: range.fromDate } : {}), ...(range.toDate ? { lte: range.toDate } : {}) } }
              : {}),
          },
        },
        select: { debit: true, credit: true, account: { select: { code: true } } },
      }),
    ]);
    const revenue = sumDecimals(ledgerLines
      .filter((line) => line.account.code === '4000')
      .map((line) => line.credit.minus(line.debit)));
    const tax = sumDecimals(ledgerLines
      .filter((line) => line.account.code === '2100')
      .map((line) => line.credit.minus(line.debit)));
    return {
      range,
      invoiceCount: invoices.length,
      subtotal: revenue,
      tax,
      revenue,
      paid: sumDecimals(invoices.map((invoice) => invoice.paidAmount)),
      invoices,
    };
  }

  async inventoryValuation(orgId: string) {
    const stock = await db.invStock.findMany({ where: { orgId }, include: { product: true, warehouse: true } });
    const rows = stock.map((row) => ({
      ...row,
      value: roundMoney(row.quantity.times(row.product.cost)),
    }));
    return { rows, totalValue: sumDecimals(rows.map((row) => row.value)) };
  }

  async taxSummary(orgId: string, range: DateRange) {
    const lines = await db.finJournalLine.findMany({
      where: {
        account: { orgId, code: { in: ['2100', '1300'] } },
        journal: {
          orgId,
          status: { in: ['POSTED', 'REVERSED'] },
          ...(range.fromDate || range.toDate
            ? { date: { ...(range.fromDate ? { gte: range.fromDate } : {}), ...(range.toDate ? { lte: range.toDate } : {}) } }
            : {}),
        },
      },
      select: { debit: true, credit: true, account: { select: { code: true } } },
    });
    const outputTax = sumDecimals(lines
      .filter((line) => line.account.code === '2100')
      .map((line) => line.credit.minus(line.debit)));
    const inputTax = sumDecimals(lines
      .filter((line) => line.account.code === '1300')
      .map((line) => line.debit.minus(line.credit)));
    return { range, outputTax, inputTax, netTaxPayable: outputTax.minus(inputTax) };
  }

  arAging(orgId: string, asOf?: Date) {
    return new ReceivablesService().aging(orgId, asOf);
  }

  apAging(orgId: string, asOf?: Date) {
    return new PayablesService().aging(orgId, asOf);
  }
}
