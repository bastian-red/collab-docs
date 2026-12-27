/**
 * Bringing dependencies up, and taking them all down again if any one of them
 * fails.
 *
 * The shape here exists because the naive version leaks. Open Postgres, then
 * open Redis, and if Redis throws, the process exits with a live Postgres pool
 * and an unhandled rejection -- which in a container is a crash loop that holds
 * a connection slot on every iteration.
 *
 * The other half is error listeners. `ioredis` emits `error` on an unreachable
 * server, and an `EventEmitter` with no `error` listener THROWS the error
 * instead of emitting it. So the listener goes on before anything can connect,
 * not after.
 */
import { createPrismaClient, pingDatabase, type PrismaClient } from '@docs/db';
import { PrismaDocumentRepository } from '@docs/db/documents';
import { HEALTH_PROBE_CHANNEL } from '@docs/shared';
import { Redis } from 'ioredis';

import type { SyncConfig } from './config.js';

export interface Dependencies {
  readonly prisma: PrismaClient;
  readonly repository: PrismaDocumentRepository;
  /** Publishes the health nonce, and is the connection the Redis extension duplicates from. */
  readonly redis: Redis;
  /** Subscribes for the duration of a health probe, and nothing else. */
  readonly probeSubscriber: Redis;
  /** One more connection to Redis, for the relay between replicas. */
  relay(): Redis;
  /**
   * Fail what waits for a Redis that is not there, instead of retrying it. For a stop
   * only: a connection dropped here does not come back.
   */
  dropRedis(which: 'lost' | 'all'): void;
  close(): Promise<void>;
}

/**
 * `lazyConnect` plus an explicit `connect()`, rather than letting ioredis dial
 * in the constructor.
 *
 * Constructing eagerly means the connection attempt races the `on('error')`
 * registration two lines below it. That race is invisible on a healthy machine
 * and is exactly the case this code has to survive: Redis being down at boot.
 */
function redisClient(url: string, role: string, onError: (error: Error) => void): Redis {
  const client = new Redis(url, {
    lazyConnect: true,
    // The default retries forever with backoff, which means a sync server with a
    // typo in REDIS_URL "starts" and then silently never relays anything. Three
    // attempts, then boot fails loudly.
    maxRetriesPerRequest: 3,
    connectionName: `collab-sync-${role}`,
  });
  client.on('error', onError);
  return client;
}

/**
 * One connection for the relay between replicas.
 *
 * `@hocuspocus/extension-redis` answers another replica with a `publish` whose promise
 * it drops. If Redis goes down at that moment, the rejection has no handler and Node
 * ends the process, with everybody connected to it. So every publish gets a handler
 * here. The promise returned is the same one, and callers that await it still see the
 * failure. The extension syncs again by itself when Redis is back.
 */
export function relayClient(redis: Redis): Redis {
  const client = redis.duplicate();
  client.on('error', (error) => console.error(`[sync] redis(relay): ${error.message}`));
  const publish = client.publish.bind(client) as (...args: unknown[]) => Promise<number>;
  client.publish = ((...args: unknown[]) => {
    const sent = publish(...args);
    sent.catch(() => undefined);
    return sent;
  }) as Redis['publish'];
  return client;
}

export async function connectDependencies(config: SyncConfig): Promise<Dependencies> {
  // Named so the teardown below can close whatever got as far as existing,
  // regardless of which step threw.
  let prisma: PrismaClient | null = null;
  let redis: Redis | null = null;
  let probeSubscriber: Redis | null = null;
  const relays: Redis[] = [];

  const closeAll = async (): Promise<void> => {
    // `allSettled`, not `all`: one close failing must not prevent the others,
    // and there is nothing useful to do with a failure at this point beyond not
    // making it worse.
    await Promise.allSettled([prisma?.$disconnect(), redis?.quit(), probeSubscriber?.quit()]);
  };

  try {
    prisma = createPrismaClient({ url: config.databaseUrl });
    // A real query, so a bad DATABASE_URL fails here rather than on the
    // first document load, by which point a client is already waiting on a
    // socket that will never sync.
    await pingDatabase(prisma);

    // After boot, an error on either connection is logged and not thrown: the
    // process is serving live sockets, and ioredis reconnects on its own. During
    // boot the same listener rejects, via the `connect()` call below.
    const logError = (role: string) => (error: Error) => {
      console.error(`[sync] redis(${role}): ${error.message}`);
    };

    redis = redisClient(config.redisUrl, 'pub', logError('pub'));
    probeSubscriber = redisClient(config.redisUrl, 'probe', logError('probe'));
    await Promise.all([redis.connect(), probeSubscriber.connect()]);

    // Proof the subscriber half works at all, before any traffic depends on it.
    // Subscribing to the probe channel here also means `health.ts` never has to
    // subscribe on the hot path; it only listens.
    await probeSubscriber.subscribe(HEALTH_PROBE_CHANNEL);

    const repository = new PrismaDocumentRepository(prisma);
    const pub = redis;
    const probe = probeSubscriber;
    const dependencies: Dependencies = {
      prisma,
      repository,
      redis,
      probeSubscriber,
      relay: () => {
        const client = relayClient(pub);
        relays.push(client);
        return client;
      },
      dropRedis: (which) => {
        for (const client of [pub, probe, ...relays]) {
          // `wait` has not been used yet, so nothing waits for it.
          const lost = client.status !== 'ready' && client.status !== 'wait';
          if (which === 'all' || lost) client.disconnect();
        }
      },
      close: closeAll,
    };
    return dependencies;
  } catch (error) {
    await closeAll();
    throw error;
  }
}
