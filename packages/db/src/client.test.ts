import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPrismaClient, pingDatabase } from './client';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pingDatabase', () => {
  it('fails, and says why, when nothing is listening', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // `$connect()` resolves here: the driver opens no connection until a query needs one.
    const prisma = createPrismaClient({ url: 'postgresql://nobody@127.0.0.1:1/none' });
    await expect(pingDatabase(prisma)).rejects.toThrow(
      'Cannot reach Postgres: DatabaseNotReachable',
    );
  });
});

describe('createPrismaClient', () => {
  it('refuses to be built without a URL, rather than falling back to a local default', () => {
    vi.stubEnv('DATABASE_URL', '');
    expect(() => createPrismaClient()).toThrow('DATABASE_URL is not set');
    vi.unstubAllEnvs();
  });
});
