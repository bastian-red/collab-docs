import type { Redis } from 'ioredis';

const QUIT_MS = 1000;

/**
 * `quit` waits for the replies in flight. Without a connection it rejects or waits for
 * one, and a server that hangs never answers it, so a stop does not depend on it.
 */
export async function closeRedis(client: Redis): Promise<void> {
  if (client.status === 'ready') {
    await Promise.race([
      client.quit().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, QUIT_MS)),
    ]);
  }
  client.disconnect();
}
