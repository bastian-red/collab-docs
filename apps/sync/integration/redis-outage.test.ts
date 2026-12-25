/**
 * Redis going down must not take the people on a replica down with it.
 *
 * This file starts its own replica and puts a small proxy between it and Redis, so
 * Redis can disappear for that replica alone, at a chosen moment.
 */
import type { PrismaClient } from '@docs/db';
import type { SessionUser } from '@docs/shared';
import { OutgoingMessage } from '@hocuspocus/server';
import { Redis } from 'ioredis';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect as netConnect, createServer, type AddressInfo, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  appendParagraph,
  connect,
  prisma,
  sleep,
  textOf,
  waitFor,
  waitForAsync,
  type Connected,
} from './support.js';

const PORT = 4103;
const BASE = `http://localhost:${PORT}`;
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6386';

/** Forwards to the real Redis. `hold` keeps what the replica sends; `cut` drops everything. */
async function redisProxy() {
  const target = new URL(REDIS_URL);
  const sockets = new Set<Socket>();
  let held = false;
  const server = createServer((client) => {
    const upstream = netConnect(Number(target.port), target.hostname);
    client.on('data', (data) => {
      if (!held) upstream.write(data);
    });
    upstream.on('data', (data) => client.write(data));
    for (const [socket, other] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => other.destroy());
    }
  });
  const listen = async (port: number): Promise<void> => {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  };
  await listen(0);
  const { port } = server.address() as AddressInfo;
  return {
    url: `redis://127.0.0.1:${port}`,
    hold: () => {
      held = true;
    },
    cut: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
    restore: async () => {
      held = false;
      await listen(port);
    },
  };
}

let db: PrismaClient;
let proxy: Awaited<ReturnType<typeof redisProxy>>;
let replica: ChildProcess;
let client: Connected;
let documentId: string;

beforeEach(async () => {
  db = prisma();
  const document = await db.document.findFirstOrThrow({
    where: { title: 'Onboarding checklist', deletedAt: null },
  });
  documentId = document.id;
  const iris = await db.user.findUniqueOrThrow({ where: { email: 'iris@collab.test' } });
  const user: SessionUser = { id: iris.id, email: iris.email, name: iris.name };

  proxy = await redisProxy();
  // node itself and not `pnpm exec tsx`, so the exit code is the replica's own.
  replica = spawn(
    process.execPath,
    ['--import', 'tsx', new URL('../src/main.ts', import.meta.url).pathname],
    {
      cwd: new URL('..', import.meta.url).pathname,
      env: { ...process.env, PORT: String(PORT), REDIS_URL: proxy.url },
      stdio: 'ignore',
    },
  );
  await waitForAsync(
    async () => (await fetch(`${BASE}/health`)).status === 200,
    `replica on ${PORT} to become healthy`,
    30_000,
  );
  client = await connect({ base: BASE, documentId, user, clientId: 91 });
});

afterEach(async () => {
  client.destroy();
  if (replica.exitCode === null) {
    replica.kill('SIGKILL');
    await once(replica, 'exit');
  }
  proxy.cut();
  await db.$disconnect();
});

describe('Redis goes down with people connected', () => {
  it('keeps the replica up when it was in the middle of answering another one', async () => {
    const peer = new Redis(REDIS_URL);
    const identifier = Buffer.from('sync-peer');
    const question = new OutgoingMessage(documentId)
      .createSyncMessage()
      .writeFirstSyncStepFor(new Y.Doc() as never)
      .toUint8Array();
    try {
      // The question arrives, the answer is held, and then the connection is gone.
      proxy.hold();
      await peer.publish(
        `collab:${documentId}`,
        Buffer.concat([Buffer.from([identifier.length]), identifier, question]),
      );
      await sleep(200);
      proxy.cut();
      // Three reconnects at most, and then ioredis rejects the held answer.
      await sleep(2000);
      expect(replica.exitCode, 'the replica must still be running').toBeNull();

      const marker = `typed while Redis was down at ${Date.now()}`;
      appendParagraph(client.doc, marker);
      await waitFor(() => !client.provider.hasUnsyncedChanges, 'the edit to be accepted');

      await proxy.restore();
      await waitForAsync(
        async () => (await fetch(`${BASE}/health`)).status === 200,
        'the replica to be healthy again',
      );
      expect(textOf(client.doc)).toContain(marker);
    } finally {
      peer.disconnect();
    }
  });

  it('stops cleanly when Redis goes away in the middle of the stop', async () => {
    // What happens when the whole stack is stopped at once.
    proxy.hold();
    replica.kill('SIGTERM');
    // The documents take a second to unload. Then the relay says goodbye to Redis.
    await sleep(1500);
    proxy.cut();
    await waitFor(() => replica.exitCode !== null || replica.signalCode !== null, 'the exit');
    expect(replica.exitCode).toBe(0);
  });
});
