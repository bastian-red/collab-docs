/**
 * Redis going down must not take the people on a replica down with it.
 *
 * This file starts its own replica and puts a small proxy between it and Redis, so
 * Redis can disappear for that replica alone, at a chosen moment.
 */
import type { PrismaClient } from '@docs/db';
import { PrismaDocumentRepository } from '@docs/db/documents';
import { loadDocument } from '@docs/doc-store';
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
  DATABASE_URL,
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

/**
 * Forwards to the server `url` names. `hold` loses what the replica sends, `slow` delays
 * it, and `cut` drops every connection.
 */
async function proxyTo(url: string) {
  const target = new URL(url);
  const sockets = new Set<Socket>();
  let held = false;
  let delay = 0;
  const server = createServer((client) => {
    const upstream = netConnect(Number(target.port), target.hostname);
    client.on('data', (data) => {
      if (delay > 0) setTimeout(() => upstream.write(data), delay);
      else if (!held) upstream.write(data);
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
  target.host = `127.0.0.1:${port}`;
  const proxied = target.toString();
  target.host = new URL(url).host;
  return {
    url: proxied,
    slow: (ms: number) => {
      delay = ms;
    },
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
let proxy: Awaited<ReturnType<typeof proxyTo>>;
let postgres: Awaited<ReturnType<typeof proxyTo>>;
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

  proxy = await proxyTo(REDIS_URL);
  postgres = await proxyTo(DATABASE_URL);
  await startReplica();
  client = await connect({ base: BASE, documentId, user, clientId: 91 });
});

async function startReplica(): Promise<void> {
  // node itself and not `pnpm exec tsx`, so the exit code is the replica's own.
  replica = spawn(
    process.execPath,
    ['--import', 'tsx', new URL('../src/main.ts', import.meta.url).pathname],
    {
      cwd: new URL('..', import.meta.url).pathname,
      env: { ...process.env, PORT: String(PORT), REDIS_URL: proxy.url, DATABASE_URL: postgres.url },
      stdio: 'ignore',
    },
  );
  await waitForAsync(
    async () => (await fetch(`${BASE}/health`)).status === 200,
    `replica on ${PORT} to become healthy`,
    30_000,
  );
}

afterEach(async () => {
  client.destroy();
  if (replica.exitCode === null) {
    replica.kill('SIGKILL');
    await once(replica, 'exit');
  }
  proxy.cut();
  postgres.cut();
  await db.$disconnect();
});

/** The exit code, within the ten seconds Docker allows. */
async function stop(): Promise<number | null> {
  replica.kill('SIGTERM');
  await once(replica, 'exit', { signal: AbortSignal.timeout(10_000) });
  return replica.exitCode;
}

/** The document as a new server would load it: from Postgres, and not from anybody's memory. */
async function storedText(): Promise<string> {
  const doc = new Y.Doc();
  await loadDocument(new PrismaDocumentRepository(db), documentId, doc);
  return textOf(doc);
}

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

  it('stops in time while Redis is down, and keeps every edit', async () => {
    proxy.cut();
    // The longer Redis is away, the longer ioredis waits between tries, and the stop used
    // to wait with it: a short outage does not show it.
    await sleep(20_000);
    // Typed up to the last moment, and Postgres takes a second to hear of it: the browser
    // is told "saved" before the row is written.
    postgres.slow(300);
    const markers = Array.from({ length: 5 }, (_, i) => `outage edit ${i} at ${Date.now()}`);
    for (const marker of markers) appendParagraph(client.doc, marker);
    await waitFor(() => !client.provider.hasUnsyncedChanges, 'the edits to be accepted');

    expect(await stop()).toBe(0);
    const text = await storedText();
    for (const marker of markers) expect(text).toContain(marker);
  }, 60_000);

  it('stops in time when Redis is connected and does not answer', async () => {
    proxy.hold();
    const marker = `Redis was silent at ${Date.now()}`;
    appendParagraph(client.doc, marker);
    await waitFor(() => !client.provider.hasUnsyncedChanges, 'the edit to be accepted');
    expect(await stop()).toBe(0);
    expect(await storedText()).toContain(marker);
  });
});

describe('a stop with everything up', () => {
  it('writes the edits Postgres has not heard of yet', async () => {
    postgres.slow(300);
    const markers = Array.from({ length: 5 }, (_, i) => `last words ${i} at ${Date.now()}`);
    for (const marker of markers) appendParagraph(client.doc, marker);
    await waitFor(() => !client.provider.hasUnsyncedChanges, 'the edits to be accepted');
    expect(await stop()).toBe(0);
    const text = await storedText();
    for (const marker of markers) expect(text).toContain(marker);
  });

  it('exits 0 when nobody opened a document', async () => {
    client.destroy();
    await stop();
    await startReplica();
    expect(await stop()).toBe(0);
  });
});

describe('Postgres goes down with people connected', () => {
  it('writes the edits made meanwhile once it is back, with nobody typing', async () => {
    postgres.cut();
    const marker = `typed while Postgres was down at ${Date.now()}`;
    appendParagraph(client.doc, marker);
    await waitFor(() => !client.provider.hasUnsyncedChanges, 'the edit to be accepted');
    await sleep(500);
    expect(await storedText()).not.toContain(marker);

    await postgres.restore();
    await waitForAsync(async () => (await storedText()).includes(marker), 'the edit to be stored');
    expect(replica.exitCode).toBeNull();
    expect(await stop()).toBe(0);
  });
});
