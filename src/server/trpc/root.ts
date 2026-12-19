import { createTRPCRouter } from './trpc';
import { authRouter } from './routers/auth';
import { salesRouter } from '@/modules/sales/router';
import { inventoryRouter } from '@/modules/inventory/router';
import { purchasingRouter } from '@/modules/purchasing/router';
import { financeRouter } from '@/modules/finance/router';
import { dashboardRouter } from '@/modules/dashboard/router';
import { adminRouter } from '@/modules/admin/router';
import { importsRouter } from '@/modules/imports/router';

export const appRouter = createTRPCRouter({
  auth: authRouter,
  sales: salesRouter,
  inventory: inventoryRouter,
  purchasing: purchasingRouter,
  finance: financeRouter,
  dashboard: dashboardRouter,
  admin: adminRouter,
  imports: importsRouter,
});

export type AppRouter = typeof appRouter;
