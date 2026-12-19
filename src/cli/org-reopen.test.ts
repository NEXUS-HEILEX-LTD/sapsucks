import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn(),
    organization: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

import { db } from '@/shared/db/client';
import { reopenOrganizationCommand } from './org-reopen';
import { UsageError } from './terminal';

describe('pnpm org:reopen', () => {
  let output: string[];
  const run = (...args: string[]) => reopenOrganizationCommand(args, { print: (line) => output.push(line) });
  const closedAt = new Date('2026-12-01T09:00:00Z');

  beforeEach(() => {
    output = [];
    vi.clearAllMocks();
    vi.mocked(db.$transaction).mockImplementation((async (work: any) => work(db)) as any);
    vi.mocked(db.organization.findUnique).mockResolvedValue({ id: 'org-1', name: 'Acme', closedAt } as any);
    vi.mocked(db.organization.updateMany).mockResolvedValue({ count: 1 });
  });

  it('reopens the organization and records it', async () => {
    await run('acme');

    expect(db.organization.updateMany).toHaveBeenCalledWith({
      where: { id: 'org-1', closedAt: { not: null } },
      data: { closedAt: null },
    });
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId: 'org-1', userId: undefined, action: 'REOPEN', oldValues: { closedAt: closedAt.toISOString() } }),
    });
    expect(output).toEqual(['Acme is open again. Its users can sign in with the passwords they had.']);
  });

  it('lists the closed organizations when none is named', async () => {
    vi.mocked(db.organization.findMany).mockResolvedValueOnce([{ id: 'org-1', slug: 'acme', name: 'Acme', closedAt }] as any);
    await run();
    expect(output).toContain('  acme  Acme, closed on 2026-12-01');
    expect(output.at(-1)).toContain('Usage: pnpm org:reopen <slug>');

    output = [];
    vi.mocked(db.organization.findMany).mockResolvedValueOnce([]);
    await run();
    expect(output).toEqual(['No organization is closed.']);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('explains why it cannot reopen', async () => {
    vi.mocked(db.organization.updateMany).mockResolvedValueOnce({ count: 0 });
    await expect(run('acme')).rejects.toThrow('The organization "acme" is not closed');
    vi.mocked(db.organization.findUnique).mockResolvedValueOnce(null);
    await expect(run('nope')).rejects.toThrow('No organization has the slug "nope"');
    await expect(run('acme', 'other')).rejects.toThrow(UsageError);
    await expect(run('--all')).rejects.toThrow(UsageError);
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
});
