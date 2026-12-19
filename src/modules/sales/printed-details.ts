import type { Prisma } from '@prisma/client';
import { companyDetailsOf } from '@/shared/company-details';
import type { TransactionClient } from '@/shared/db/erp';

/**
 * What an invoice or credit note prints about its sender and its customer. It is stored when the
 * document is issued, so printing it again later shows what was sent, whatever changed since.
 */
export async function printedParties(tx: TransactionClient, orgId: string, customerId: string) {
  const organization = await tx.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { name: true, settings: true },
  });
  const { name, billingAddress, taxId } = await tx.salesCustomer.findUniqueOrThrow({
    where: { id: customerId, orgId },
    select: { name: true, billingAddress: true, taxId: true },
  });
  return {
    companyDetails: { ...companyDetailsOf(organization) } satisfies Prisma.InputJsonObject,
    customerDetails: { name, billingAddress, taxId } satisfies Prisma.InputJsonObject,
  };
}
