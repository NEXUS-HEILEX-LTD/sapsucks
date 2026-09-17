import type { AccountType } from '@prisma/client';
import { db } from '@/shared/db/client';
import { decimal, money } from '@/shared/domain';
import { ReceivablesService } from '@/modules/finance/receivables/service';
import { PayablesService } from '@/modules/finance/payables/service';

interface DateRange {
  fromDate?: Date;
  toDate?: Date;
}

function normalBalance(type: AccountType, debit: number, credit: number) {
  return ['ASSET', 'EXPENSE'].includes(type) ? money(debit - credit) : money(credit - debit);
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
      const debit = money(account.journalLines.reduce((sum, line) => sum + decimal(line.debit), 0));
      const credit = money(account.journalLines.reduce((sum, line) => sum + decimal(line.credit), 0));
      return { id: account.id, code: account.code, name: account.name, type: account.type, debit, credit, balance: normalBalance(account.type, debit, credit) };
    });
    return {
      range,
      rows,
      totalDebit: money(rows.reduce((sum, row) => sum + row.debit, 0)),
      totalCredit: money(rows.reduce((sum, row) => sum + row.credit, 0)),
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
    let runningBalance = 0;
    return {
      account,
      range,
      rows: lines.map((line) => {
        runningBalance = money(runningBalance + normalBalance(account.type, decimal(line.debit), decimal(line.credit)));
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
    const revenue = trial.rows.filter((row) => row.type === 'REVENUE').reduce((sum, row) => sum + row.balance, 0);
    const expense = trial.rows.filter((row) => row.type === 'EXPENSE').reduce((sum, row) => sum + row.balance, 0);
    const retainedEarnings = money(revenue - expense);
    return {
      asOf,
      ...groups,
      retainedEarnings,
      totalAssets: money(groups.assets.reduce((sum, row) => sum + row.balance, 0)),
      totalLiabilities: money(groups.liabilities.reduce((sum, row) => sum + row.balance, 0)),
      totalEquity: money(groups.equity.reduce((sum, row) => sum + row.balance, 0) + retainedEarnings),
    };
  }

  async incomeStatement(orgId: string, range: DateRange) {
    const trial = await this.trialBalance(orgId, range);
    const revenue = trial.rows.filter((row) => row.type === 'REVENUE');
    const expenses = trial.rows.filter((row) => row.type === 'EXPENSE');
    const totalRevenue = money(revenue.reduce((sum, row) => sum + row.balance, 0));
    const totalExpenses = money(expenses.reduce((sum, row) => sum + row.balance, 0));
    return { range, revenue, expenses, totalRevenue, totalExpenses, netIncome: money(totalRevenue - totalExpenses) };
  }

  async cashFlow(orgId: string, range: DateRange) {
    const cashAccounts = await db.finAccount.findMany({ where: { orgId, type: 'ASSET', code: { startsWith: '10' } } });
    const rows = await Promise.all(cashAccounts.map((account) => this.generalLedger(orgId, account.id, range)));
    const netCashFlow = money(rows.flatMap((row) => row?.rows ?? []).reduce((sum, row) => sum + decimal(row.debit) - decimal(row.credit), 0));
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
    const revenue = money(ledgerLines
      .filter((line) => line.account.code === '4000')
      .reduce((sum, line) => sum + decimal(line.credit) - decimal(line.debit), 0));
    const tax = money(ledgerLines
      .filter((line) => line.account.code === '2100')
      .reduce((sum, line) => sum + decimal(line.credit) - decimal(line.debit), 0));
    return {
      range,
      invoiceCount: invoices.length,
      subtotal: revenue,
      tax,
      revenue,
      paid: money(invoices.reduce((sum, invoice) => sum + decimal(invoice.paidAmount), 0)),
      invoices,
    };
  }

  async inventoryValuation(orgId: string) {
    const stock = await db.invStock.findMany({ where: { orgId }, include: { product: true, warehouse: true } });
    const rows = stock.map((row) => ({
      ...row,
      value: money(decimal(row.quantity) * decimal(row.product.cost)),
    }));
    return { rows, totalValue: money(rows.reduce((sum, row) => sum + row.value, 0)) };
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
    const outputTax = money(lines
      .filter((line) => line.account.code === '2100')
      .reduce((sum, line) => sum + decimal(line.credit) - decimal(line.debit), 0));
    const inputTax = money(lines
      .filter((line) => line.account.code === '1300')
      .reduce((sum, line) => sum + decimal(line.debit) - decimal(line.credit), 0));
    return { range, outputTax, inputTax, netTaxPayable: money(outputTax - inputTax) };
  }

  arAging(orgId: string, asOf?: Date) {
    return new ReceivablesService().aging(orgId, asOf);
  }

  apAging(orgId: string, asOf?: Date) {
    return new PayablesService().aging(orgId, asOf);
  }
}
