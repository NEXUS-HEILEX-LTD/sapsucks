import { createTRPCRouter } from '@/server/trpc/trpc';
import { accountsRouter } from './accounts/router';
import { journalEntriesRouter } from './journal-entries/router';
import { receivablesRouter } from './receivables/router';
import { payablesRouter } from './payables/router';
import { paymentsRouter } from './payments/router';
import { reportsRouter } from './reports/router';
import { booksRouter } from './books/router';
import { openingBalancesRouter } from './opening-balances/router';

export const financeRouter = createTRPCRouter({
  accounts: accountsRouter,
  journalEntries: journalEntriesRouter,
  receivables: receivablesRouter,
  payables: payablesRouter,
  payments: paymentsRouter,
  reports: reportsRouter,
  books: booksRouter,
  openingBalances: openingBalancesRouter,
});
