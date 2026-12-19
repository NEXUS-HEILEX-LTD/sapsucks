import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { retryLostRaces } from './transactions';

const failure = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: 'test', meta });

describe('retryLostRaces', () => {
  it.each([
    ['a conflict that Prisma reports', failure('P2034')],
    ['a conflict in a raw query', failure('P2010', { code: '40001' })],
    ['a record that somebody else has just added', failure('P2002')],
  ])('tries again after %s', async (_label, error) => {
    const transaction = vi.fn().mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockResolvedValue('saved');
    await expect(retryLostRaces(transaction)).resolves.toBe('saved');
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it('gives up after a few attempts', async () => {
    const error = failure('P2034');
    const transaction = vi.fn().mockRejectedValue(error);
    await expect(retryLostRaces(transaction)).rejects.toBe(error);
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it.each([failure('P2003'), failure('P2010', { code: '22003' }), new Error('broken')])('does not repeat other failures', async (error) => {
    const transaction = vi.fn().mockRejectedValue(error);
    await expect(retryLostRaces(transaction)).rejects.toBe(error);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
