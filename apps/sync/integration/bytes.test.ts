/**
 * Binary columns, byte for byte, through the real driver.
 *
 * Every other test here compares documents, and a document can survive a change in its
 * bytes that a later merge would not. So Postgres itself is asked what it holds, in
 * hex, and the answer is compared with what was handed over and with what comes back.
 */
import type { PrismaClient } from '@docs/db';
import { PrismaDocumentRepository } from '@docs/db/documents';
import { documentFingerprint, encodeState, loadDocument, planCompaction } from '@docs/doc-store';
import { emptyDocumentStateBytes } from '@docs/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { PrismaVersionStore } from '../src/versions.js';
import { appendParagraph, prisma } from './support.js';

let db: PrismaClient;
let repository: PrismaDocumentRepository;
let documentId = '';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** All 256 byte values, as a view into the middle of a larger allocation. */
function everyByte(): Uint8Array {
  const pool = new Uint8Array(1024).fill(0xee);
  const view = pool.subarray(100, 356);
  for (let i = 0; i < 256; i += 1) view[i] = i;
  return view;
}

async function storedUpdate(seq: bigint): Promise<string | undefined> {
  const rows = await db.$queryRaw<Array<{ hex: string }>>`
    SELECT encode("update", 'hex') AS hex FROM "document_updates"
     WHERE "document_id" = ${documentId} AND "seq" = ${seq}
  `;
  return rows[0]?.hex;
}

beforeAll(() => {
  db = prisma();
  repository = new PrismaDocumentRepository(db);
});

beforeEach(async () => {
  const row = await db.document.create({
    data: { title: 'Bytes', state: emptyDocumentStateBytes() },
    select: { id: true },
  });
  documentId = row.id;
  return async () => {
    await db.document.delete({ where: { id: row.id } });
  };
});

afterAll(async () => {
  await db.$disconnect();
});

describe('bytes', () => {
  it('keeps every byte value of an update, written from a view and read back on its own', async () => {
    const written = everyByte();
    const seq = await repository.appendUpdate(documentId, written, null);
    expect(await storedUpdate(seq)).toBe(hex(written));

    const [read] = await repository.loadUpdates(documentId, 0n);
    expect(hex(read!.update)).toBe(hex(written));
    // Owns its memory: `.buffer` holds this update and nothing next to it.
    expect(read!.update.buffer.byteLength).toBe(256);
  });

  it('keeps a checkpoint, and removes only the updates it folded in', async () => {
    const state = everyByte();
    await repository.appendUpdate(documentId, Uint8Array.of(1), null);
    await repository.appendUpdate(documentId, Uint8Array.of(2), null);
    await repository.compact({ documentId, state, stateSeq: 1n, contentText: 'text' });

    const rows = await db.$queryRaw<Array<{ hex: string }>>`
      SELECT encode("state", 'hex') AS hex FROM "documents" WHERE "id" = ${documentId}
    `;
    expect(rows[0]?.hex).toBe(hex(state));

    const snapshot = await repository.loadSnapshot(documentId);
    expect(hex(snapshot!.state)).toBe(hex(state));
    expect(snapshot!.state.buffer.byteLength).toBe(256);
    expect((await repository.loadUpdates(documentId, 0n)).map((row) => hex(row.update))).toEqual([
      '02',
    ]);
  });

  it('keeps a version snapshot', async () => {
    const state = everyByte();
    const seen: string[] = [];
    const versions = new PrismaVersionStore(db, (bytes) => {
      seen.push(hex(bytes));
      return 'fingerprint';
    });
    await versions.createVersion({
      documentId,
      n: 1,
      state,
      kind: 'AUTO',
      label: null,
      authorId: null,
    });
    const rows = await db.$queryRaw<Array<{ hex: string }>>`
      SELECT encode("state", 'hex') AS hex FROM "document_versions" WHERE "document_id" = ${documentId}
    `;
    expect(rows[0]?.hex).toBe(hex(state));
    await versions.lastVersion(documentId);
    expect(seen).toEqual([hex(state)]);
  });

  it('merges two writers from the log and from a checkpoint to the same document', async () => {
    const one = new Y.Doc();
    const two = new Y.Doc();
    one.clientID = 501;
    two.clientID = 502;
    // Written without seeing each other, in text that is not one byte per character.
    appendParagraph(one, 'Señal de Iris: naïve café, 日本語, 🙂');
    appendParagraph(two, 'Señal de Theo: Ωμέγα, 🧵');
    for (const doc of [one, two]) {
      await repository.appendUpdate(documentId, Y.encodeStateAsUpdate(doc), null);
    }
    Y.applyUpdate(one, Y.encodeStateAsUpdate(two));

    const fromLog = new Y.Doc();
    await loadDocument(repository, documentId, fromLog);
    expect(documentFingerprint(fromLog)).toBe(documentFingerprint(one));

    const log = await repository.loadUpdates(documentId, 0n);
    await repository.compact(planCompaction(documentId, fromLog, log)!);
    const fromCheckpoint = new Y.Doc();
    await loadDocument(repository, documentId, fromCheckpoint);
    expect(await repository.loadUpdates(documentId, 0n)).toEqual([]);
    expect(hex(encodeState(fromCheckpoint))).toBe(hex(encodeState(fromLog)));

    for (const doc of [one, two, fromLog, fromCheckpoint]) doc.destroy();
  });
});
