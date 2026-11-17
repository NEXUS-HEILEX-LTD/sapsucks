import { createTRPCRouter } from '@/server/trpc/trpc';
import { productsRouter } from './products/router';
import { warehousesRouter } from './warehouses/router';
import { stockRouter } from './stock/router';
import { adjustmentsRouter } from './adjustments/router';
import { valuationRouter } from './valuation-router';

export const inventoryRouter = createTRPCRouter({
  products: productsRouter,
  warehouses: warehousesRouter,
  stock: stockRouter,
  adjustments: adjustmentsRouter,
  valuation: valuationRouter,
});
