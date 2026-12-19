import { afterAll, describe, expect, it } from 'vitest';
import { db } from '@/shared/db/client';
import { databaseAvailable, registerOrganization, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

describe.skipIf(!databaseAvailable)('company details on PostgreSQL', () => {
  it('keeps company details per organization and audits only the ones that changed', async () => {
    const { runId, orgId, caller } = await registerOrganization('Company Details');
    const other = await registerOrganization('Other Company');
    const details = {
      address: { street: '1 Main Street', city: 'Springfield', state: 'IL', zip: '62701', country: 'US' },
      taxId: 'US-123',
      email: 'billing@example.com',
      phone: '+1 555 0100',
      paymentInstructions: 'Example Bank\nAccount 42',
    };

    await caller.admin.organization.update({ settings: details });
    // The settings page sends every detail again with each save. PostgreSQL returns the parts of
    // the stored address in its own order, which must not look like a change.
    await caller.admin.organization.update({ settings: { ...details, phone: null } });

    const events = await db.auditLog.findMany({
      where: { orgId, entityType: 'Organization', action: 'UPDATE' },
      orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
      select: { oldValues: true, newValues: true },
    });
    expect(events).toEqual([
      { oldValues: { address: null, taxId: null, email: null, phone: null, paymentInstructions: null }, newValues: details },
      { oldValues: { phone: '+1 555 0100' }, newValues: { phone: null } },
    ]);
    expect(await caller.admin.organization.companyDetails()).toEqual({
      name: `Company Details Tenant ${runId}`, ...details, phone: null,
    });
    expect(await other.caller.admin.organization.companyDetails()).toEqual({
      name: `Other Company Tenant ${other.runId}`,
      address: null, taxId: null, email: null, phone: null, paymentInstructions: null,
    });
  });
});
