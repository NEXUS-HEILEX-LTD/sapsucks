import { afterAll, describe, expect, it } from 'vitest';
import { addDays, businessDate } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { databaseAvailable, registerOrganization, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

describe.skipIf(!databaseAvailable)('Retiring products and customers on PostgreSQL', () => {
  it('is not blocked by quotes that expired but are not marked so yet', async () => {
    const { runId, orgId, caller } = await registerOrganization('Expired Quotes');
    const yesterday = addDays(businessDate(new Date(), 'UTC'), -1);
    let count = 0;
    /** A product and customer whose only document is a quote in the given state. */
    const quoted = async (status: 'DRAFT' | 'SENT', validUntil: Date) => {
      const product = await caller.inventory.products.create({ sku: `${(count += 1)}-${runId}`, name: 'Quoted Widget' });
      const customer = await caller.sales.customers.create({ name: 'Quoted Customer' });
      const quote = await caller.sales.quotes.create({
        customerId: customer.id,
        lines: [{ productId: product.id, quantity: 1, unitPrice: 10 }],
      });
      if (status === 'SENT') await caller.sales.quotes.updateStatus({ id: quote.id, status });
      await db.salesQuote.update({ where: { id: quote.id }, data: { validUntil } });
      return { product, customer, quote };
    };

    type Quoted = Awaited<ReturnType<typeof quoted>>;
    const retirements: Record<string, (records: Quoted) => Promise<unknown>> = {
      'deactivate a product': ({ product }) => caller.inventory.products.update({ id: product.id, isActive: false }),
      'delete a product': ({ product }) => caller.inventory.products.delete({ id: product.id }),
      'deactivate a customer': ({ customer }) => caller.sales.customers.update({ id: customer.id, isActive: false }),
      'delete a customer': ({ customer }) => caller.sales.customers.delete({ id: customer.id }),
    };

    for (const [action, retire] of Object.entries(retirements)) {
      for (const status of ['DRAFT', 'SENT'] as const) {
        const expired = await quoted(status, yesterday);
        await expect(retire(expired), `${action} with an expired ${status} quote`).resolves.toBeDefined();
        // The quote is marked, and audited, like when quotes are listed.
        expect((await db.salesQuote.findUniqueOrThrow({ where: { id: expired.quote.id } })).status).toBe('EXPIRED');
        expect(await db.auditLog.count({ where: { orgId, entityId: expired.quote.id, action: 'EXPIRE' } })).toBe(1);
      }
      const valid = await quoted('SENT', addDays(yesterday, 1));
      await expect(retire(valid), `${action} with a quote valid today`).rejects.toMatchObject({ code: 'CONFLICT' });
    }
  }, 30_000);
});
