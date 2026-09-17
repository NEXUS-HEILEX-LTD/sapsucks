import { createTRPCRouter } from '@/server/trpc/trpc';
import { vendorsRouter } from './vendors/router';
import { purchaseOrdersRouter } from './purchase-orders/router';
import { receiptsRouter } from './receipts/router';
import { billsRouter } from './bills/router';

export const purchasingRouter = createTRPCRouter({
  vendors: vendorsRouter,
  purchaseOrders: purchaseOrdersRouter,
  receipts: receiptsRouter,
  bills: billsRouter,
});
