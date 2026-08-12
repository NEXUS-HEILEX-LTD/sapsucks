import { createTRPCRouter } from '@/server/trpc/trpc';
import { vendorsRouter } from './vendors/router';
import { purchaseOrdersRouter } from './purchase-orders/router';

export const purchasingRouter = createTRPCRouter({
  vendors: vendorsRouter,
  purchaseOrders: purchaseOrdersRouter,
});
