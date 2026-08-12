import { createTRPCRouter } from '@/server/trpc/trpc';
import { productsRouter } from './products/router';
import { warehousesRouter } from './warehouses/router';
import { stockRouter } from './stock/router';

export const inventoryRouter = createTRPCRouter({
  products: productsRouter,
  warehouses: warehousesRouter,
  stock: stockRouter,
});
