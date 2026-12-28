/**
 * The API when Redis or Postgres goes away while it runs, and when it is stopped.
 *
 * This starts the built program, because the question is whether the PROCESS lives and
 * which code it exits with.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { proxyTo } from './proxy';
import {
  boot,
  call,
  createDocument,
  DATABASE_URL,
  IRIS,
  loadSeedUsers,
  randomAddress,
  removeDocuments,
  uniqueTitle,
  type Harness,
} from './support';

const PORT = 4105;
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6386';

let harness: Harness;
let documentId: string;
let postgres: Awaited<ReturnType<typeof proxyTo>>;
let redis: Awaited<ReturnType<typeof proxyTo>>;
let child: ChildProcess;
let output = '';
/** The program under test, in the shape `call` takes. */
let api: Harness;

async function start(): Promise<void> {
  output = '';
  child = spawn(process.execPath, [join(__dirname, '../dist/main.js')], {
    env: {
      ...process.env,
      DATABASE_URL: postgres.url,
      REDIS_URL: redis.url,
      PORT: '',
      API_PORT: String(PORT),
    },
  });
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (data) => (output += String(data)));
  await healthy();
}

async function healthy(): Promise<void> {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
    if ((await fetch(`${api.base}/health`).catch(() => null))?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the API never became healthy; output: ${output}`);
}

/** The exit code, or a timeout at the ten seconds Docker allows. */
async function stop(): Promise<number | string | null> {
  child.kill('SIGTERM');
  await once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
  return child.exitCode ?? child.signalCode;
}

async function without<T>(
  server: { cut(): void; restore(): Promise<void> },
  run: () => Promise<T>,
) {
  server.cut();
  try {
    return await run();
  } finally {
    await server.restore();
  }
}

const signIn = (address: string) =>
  call(api, 'POST', '/auth/sign-in', {
    address,
    body: { email: IRIS.email, password: 'not the password' },
  });

beforeAll(async () => {
  harness = await boot();
  await loadSeedUsers(harness.db);
  api = { ...harness, base: `http://127.0.0.1:${String(PORT)}` };
  documentId = await createDocument(harness, IRIS, uniqueTitle('outage'));
  postgres = await proxyTo(DATABASE_URL);
  redis = await proxyTo(REDIS_URL);
});

afterEach(() => {
  child.kill('SIGKILL');
});

afterAll(async () => {
  postgres.cut();
  redis.cut();
  await removeDocuments(harness.db, [documentId]);
  await harness.close();
});

describe('without Redis', () => {
  it('works, sign-in still has a budget, and it stops cleanly', async () => {
    await start();
    await without(redis, async () => {
      const read = await call(api, 'GET', `/documents/${documentId}`, { user: IRIS });
      const title = uniqueTitle('renamed in an outage');
      const renamed = await call(api, 'PATCH', `/documents/${documentId}`, {
        user: IRIS,
        body: { title },
      });
      expect([read.status, renamed.status]).toEqual([200, 200]);

      const address = randomAddress();
      const statuses: number[] = [];
      for (let i = 0; i < 11; i += 1) statuses.push((await signIn(address)).status);
      expect(statuses).toEqual([...Array<number>(10).fill(400), 429]);

      expect(await stop(), output).toBe(0);
    });
  });
});

describe('without Postgres', () => {
  it('answers 503 with a sentence, recovers, and stops cleanly', async () => {
    await start();
    await without(postgres, async () => {
      const replies = [
        await call(api, 'GET', '/documents', { user: IRIS }),
        await call(api, 'POST', '/documents', { user: IRIS, body: { title: 'x' } }),
        await signIn(randomAddress()),
      ];
      expect(replies.map(({ status, body }) => [status, body])).toEqual(
        replies.map(() => [
          503,
          { code: 'UNAVAILABLE', message: 'The database is not answering. Try again in a moment.' },
        ]),
      );
    });
    await healthy();
    expect((await call(api, 'GET', '/documents', { user: IRIS })).status).toBe(200);
    await without(postgres, async () => expect(await stop(), output).toBe(0));
  });
});

describe('a stop', () => {
  it('is not held up by a connection nobody used', async () => {
    await start();
    const silent = connect(PORT, '127.0.0.1');
    silent.on('error', () => undefined);
    await once(silent, 'connect');
    expect(await stop()).toBe(0);
    silent.destroy();
  });
});
