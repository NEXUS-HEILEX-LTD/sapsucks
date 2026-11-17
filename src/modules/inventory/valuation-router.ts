import { anyPermissionProcedure, createTRPCRouter } from '@/server/trpc/trpc';
import { revalueInventory } from './valuation';

export const valuationRouter = createTRPCRouter({
  // Inventory managers and accountants may clear valuation drift; it posts to 1200 and 5100.
  revalue: anyPermissionProcedure(['inventory.adjustments.create', 'finance.journals.create']).mutation(
    ({ ctx }) => revalueInventory(ctx.user.orgId, ctx.user.id)
  ),
});
