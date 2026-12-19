import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/modules/admin/organization-closing', () => ({ closedOrganizations: vi.fn() }));
vi.mock('@/modules/admin/organization-deletion', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/modules/admin/organization-deletion')>(),
  countOrganizationRows: vi.fn(),
  deleteClosedOrganization: vi.fn(),
}));

import { closedOrganizations } from '@/modules/admin/organization-closing';
import { countOrganizationRows, deleteClosedOrganization } from '@/modules/admin/organization-deletion';
import { deleteClosedCommand } from './org-delete-closed';
import { UsageError } from './terminal';

describe('pnpm org:delete-closed', () => {
  let output: string[];
  let answers: string[];
  const run = (...args: string[]) => deleteClosedCommand(args, {
    print: (line) => output.push(line),
    ask: async (question) => { output.push(question); return answers.shift() ?? ''; },
  });

  beforeEach(() => {
    output = [];
    answers = [];
    vi.clearAllMocks();
    vi.useFakeTimers({ now: new Date('2026-12-19T12:00:00Z') });
    vi.mocked(closedOrganizations).mockResolvedValue([
      { id: 'org-old', slug: 'old', name: 'Old Ltd', closedAt: new Date('2016-12-01T09:00:00Z') },
      { id: 'org-new', slug: 'new', name: 'New Ltd', closedAt: new Date('2026-12-01T09:00:00Z') },
    ]);
    vi.mocked(countOrganizationRows).mockResolvedValue([{ model: 'User', rows: 2 }, { model: 'AuditLog', rows: 12_345 }]);
    vi.mocked(deleteClosedOrganization).mockResolvedValue([{ model: 'AuditLog', rows: 12_345 }, { model: 'User', rows: 2 }]);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('shows what it would delete and waits for the slug before it does', async () => {
    answers = ['old'];
    vi.mocked(deleteClosedOrganization).mockImplementationOnce(async () => {
      expect(output.join('\n')).toContain('Old Ltd (old), closed on 2016-12-01, has these rows:');
      expect(output).toContain('      12,345  AuditLog');
      expect(output).toContain('      12,347  in total');
      expect(output.at(-1)).toBe('Type old to delete it, or press Enter to keep it: ');
      return [{ model: 'User', rows: 12_347 }];
    });

    await run();

    expect(deleteClosedOrganization).toHaveBeenCalledExactlyOnceWith('org-old', 3_653);
    expect(output.join('\n')).toContain('Deleted Old Ltd (old, id org-old) with 12,347 rows at 2026-12-19T12:00:00.000Z.');
    expect(output.join('\n')).toContain('New Ltd (new), closed on 2026-12-01, cannot be deleted before 2036-12-01.');
    expect(countOrganizationRows).not.toHaveBeenCalledWith('org-new');
  });

  it.each(['', 'y', 'yes', 'OLD', 'new'])('keeps the organization when the answer is "%s"', async (answer) => {
    answers = [answer];
    await run();
    expect(deleteClosedOrganization).not.toHaveBeenCalled();
    expect(output).toContain('Kept Old Ltd.');
  });

  it('follows the retention setting and asks about each organization in turn', async () => {
    vi.stubEnv('CLOSED_ORGANIZATION_RETENTION_DAYS', '18');
    answers = ['', 'new'];
    await run();
    expect(deleteClosedOrganization).toHaveBeenCalledExactlyOnceWith('org-new', 18);
  });

  it('does not let a name rewrite what the operator sees', async () => {
    vi.mocked(closedOrganizations).mockResolvedValue([
      { id: 'org-old', slug: 'old', name: 'Old\n\u001b[2JKept\u202e Ltd', closedAt: new Date('2016-12-01T09:00:00Z') },
    ]);
    await run();
    expect(output).toContain('Kept Old??[2JKept? Ltd.');
    // Line breaks the command itself puts in are fine.
    expect(output.join('').replaceAll('\n', '')).not.toMatch(/\p{C}/u);
  });

  it('can be limited to one organization', async () => {
    await run('new');
    expect(output).toEqual(['New Ltd (new), closed on 2026-12-01, cannot be deleted before 2036-12-01.']);
    output = [];
    await run('other');
    expect(output).toEqual(['No closed organization has the slug "other".']);
    await expect(run('old', 'new')).rejects.toThrow(UsageError);
    await expect(run('--yes')).rejects.toThrow(UsageError);
    expect(deleteClosedOrganization).not.toHaveBeenCalled();
  });

  it.each(['ten', '-1', '1.5', '36501'])('does nothing while the retention period is "%s"', async (value) => {
    vi.stubEnv('CLOSED_ORGANIZATION_RETENTION_DAYS', value);
    await expect(run()).rejects.toThrow(`CLOSED_ORGANIZATION_RETENTION_DAYS must be a whole number of days from 0 to 36500, not "${value}"`);
    expect(output).toEqual([]);
  });
});
