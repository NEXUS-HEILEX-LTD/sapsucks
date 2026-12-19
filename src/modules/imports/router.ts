import { z } from 'zod';
import { getEffectivePermissions, hasPermission } from '@/core/permissions';
import { createTRPCRouter, permissionProcedure, type Context } from '@/server/trpc/trpc';
import type { ImportUser } from './importers';
import { IMPORT_TOO_LARGE, importKinds, MAX_PACKED_LENGTH, type ImportKindName } from './kinds';
import { checkImport, runImport } from './service';
import { unpackFile } from './unpack';

/** The text of a CSV file, compressed with gzip and written in base64. */
const file = z.object({ packed: z.string().max(MAX_PACKED_LENGTH, IMPORT_TOO_LARGE) });

function importUser(user: NonNullable<Context['user']>): ImportUser {
  const permissions = getEffectivePermissions(user.role, user.permissions);
  return { id: user.id, orgId: user.orgId, can: (permission) => hasPermission(permissions, permission) };
}

const importRouter = (name: ImportKindName) => {
  // The same permission as for creating one of these records by hand.
  const procedure = permissionProcedure(importKinds[name].permission);
  return createTRPCRouter({
    // Saves nothing, but a file is too long for the address of a query.
    check: procedure.input(file).mutation(({ ctx, input }) => checkImport(importUser(ctx.user), name, unpackFile(input.packed))),
    run: procedure
      .input(file.extend({ idempotencyKey: z.uuid() }))
      .mutation(({ ctx, input }) => runImport(importUser(ctx.user), name, unpackFile(input.packed), input.idempotencyKey)),
  });
};

export const importsRouter = createTRPCRouter({
  customers: importRouter('customers'),
  vendors: importRouter('vendors'),
  products: importRouter('products'),
  openingInvoices: importRouter('openingInvoices'),
  openingBills: importRouter('openingBills'),
  openingStock: importRouter('openingStock'),
});
