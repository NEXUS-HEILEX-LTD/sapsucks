import { createTRPCRouter } from '@/server/trpc/trpc';
import { customersRouter } from './customers/router';
import { pricingRouter } from './pricing/router';
import { quotesRouter } from './quotes/router';
import { ordersRouter } from './orders/router';
import { invoicesRouter } from './invoices/router';
import { creditNotesRouter } from './credit-notes/router';

export const salesRouter = createTRPCRouter({
  customers: customersRouter,
  pricing: pricingRouter,
  quotes: quotesRouter,
  orders: ordersRouter,
  invoices: invoicesRouter,
  creditNotes: creditNotesRouter,
});
