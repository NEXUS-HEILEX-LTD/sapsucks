import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({ db: { $transaction: vi.fn() } }));

import { db } from '@/shared/db/client';
import { exportOrganization } from './organization-export';

describe('exportOrganization', () => {
  const reads: Array<{ model: string; args: any }> = [];
  let customers: Array<{ id: string; total: Prisma.Decimal }>;

  beforeEach(() => {
    reads.length = 0;
    customers = Array.from({ length: 600 }, (_, index) => ({
      id: String(index).padStart(4, '0'),
      total: new Prisma.Decimal('0.1'),
    }));
    const tx = new Proxy({}, {
      get: (_target, model: string) => ({
        findMany: async (args: any) => {
          reads.push({ model, args });
          if (model !== 'salesCustomer') return [];
          return customers.filter((row) => row.id > args.where.AND[1].id.gt).slice(0, args.take);
        },
      }),
    });
    vi.mocked(db.$transaction).mockReset().mockImplementation((async (run: any) => run(tx)) as any);
  });

  it('reads a limited number of rows, and only when the last ones are written', async () => {
    let release: () => void = () => undefined;
    let text = '';
    const finished = exportOrganization('org-1', (part) => {
      text += part;
      return part.length > 1_000 ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve();
    });
    const customerReads = () => reads.filter(({ model }) => model === 'salesCustomer').length;

    for (const expected of [1, 2, 3]) {
      await vi.waitFor(() => expect(customerReads()).toBe(expected));
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(customerReads()).toBe(expected);
      release();
    }
    await finished;

    expect(reads.every(({ args }) => args.take === 250)).toBe(true);
    expect(JSON.parse(text).tables.SalesCustomer).toEqual(customers.map(({ id }) => ({ id, total: '0.1' })));
  });

  it("asks every table for the organization's rows only, from one snapshot", async () => {
    await exportOrganization('org-1', async () => undefined);

    expect(reads.length).toBeGreaterThan(30);
    for (const { model, args } of reads) {
      expect([{ id: 'org-1' }, { orgId: 'org-1' }, { [Object.keys(args.where.AND[0])[0]]: { orgId: 'org-1' } }])
        .toContainEqual(args.where.AND[0]);
      expect(model).not.toBe('refreshToken');
    }
    expect(reads.find(({ model }) => model === 'user')!.args.omit).toEqual({ passwordHash: true });
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'RepeatableRead' }));
  });

  it('stops reading when nobody takes the data any more', async () => {
    await expect(exportOrganization('org-1', async () => { throw new Error('client left'); })).rejects.toThrow('client left');
    expect(reads).toEqual([]);
  });
});
