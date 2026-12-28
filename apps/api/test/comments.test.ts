/**
 * Comments: who may leave one, who may close or delete whose, and that a commenting link
 * is enough. The roles themselves are the matrix's tests; what only a live graph shows is
 * that every route asks, and asks about THIS document.
 */
import type { Comment, SessionUser } from '@docs/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  IRIS,
  MARA,
  THEO,
  boot,
  call,
  createDocument,
  loadSeedUsers,
  removeDocuments,
  uniqueTitle,
  type Harness,
} from './support.js';

let harness: Harness;
let documentId: string;
const documents: string[] = [];

beforeAll(async () => {
  harness = await boot();
  await loadSeedUsers(harness.db);
});

afterAll(async () => {
  await removeDocuments(harness.db, documents);
  await harness.close();
});

/** Iris owns it, Theo may comment, Mara is a stranger. */
beforeEach(async () => {
  documentId = await createDocument(harness, IRIS, uniqueTitle('Commented'));
  documents.push(documentId);
  await setRole(THEO, 'COMMENTER');
});

async function setRole(person: SessionUser, role: string): Promise<void> {
  const reply = await call(harness, 'POST', `/documents/${documentId}/members`, {
    user: IRIS,
    body: { email: person.email, role },
  });
  expect(reply.status).toBe(201);
}

function say(user: SessionUser, body: string, quote?: string, suffix = '') {
  return call<Comment>(harness, 'POST', `/documents/${documentId}/comments${suffix}`, {
    user,
    body: { body, ...(quote === undefined ? {} : { quote }) },
  });
}

const list = (user: SessionUser, suffix = '') =>
  call<Comment[]>(harness, 'GET', `/documents/${documentId}/comments${suffix}`, { user });

describe('leaving a comment', () => {
  it('lets a commenter do what the role is named after, with the words it is about', async () => {
    const made = await say(THEO, 'Is this still true?', 'the durable copy');
    expect(made.status).toBe(201);

    const seen = await list(IRIS);
    expect(seen.body).toHaveLength(1);
    expect(seen.body[0]).toMatchObject({
      body: 'Is this still true?',
      quote: 'the durable copy',
      authorName: THEO.name,
      mine: false,
      resolvedAt: null,
    });
    expect((await list(THEO)).body[0]!.mine).toBe(true);
  });

  it('refuses a viewer and hides the document from a stranger', async () => {
    expect((await say(MARA, 'hello')).status).toBe(404);
    expect((await list(MARA)).status).toBe(404);

    await setRole(MARA, 'VIEWER');
    expect((await say(MARA, 'hello')).status).toBe(403);
    expect((await list(MARA)).status).toBe(403);
    expect(await harness.db.comment.count({ where: { documentId } })).toBe(0);
  });

  it('accepts a commenting link, and not a viewing one', async () => {
    const link = async (role: string) => {
      const made = await call<{ token: string }>(
        harness,
        'POST',
        `/documents/${documentId}/links`,
        { user: IRIS, body: { role } },
      );
      return `?share=${made.body.token}`;
    };
    expect((await say(MARA, 'by link', undefined, await link('VIEWER'))).status).toBe(403);
    const commenting = await link('COMMENTER');
    expect((await say(MARA, 'by link', undefined, commenting)).status).toBe(201);
    expect((await list(MARA, commenting)).body.map((row) => row.body)).toEqual(['by link']);
  });

  it('stops with the document: the trash has no comments to read or write', async () => {
    await say(THEO, 'before');
    await call(harness, 'DELETE', `/documents/${documentId}`, { user: IRIS });
    expect((await list(IRIS)).status).toBe(404);
    expect((await say(THEO, 'after')).status).toBe(404);
  });
});

describe('closing and deleting', () => {
  const settle = (user: SessionUser, id: string, resolved: boolean) =>
    call<Comment>(harness, 'PATCH', `/documents/${documentId}/comments/${id}`, {
      user,
      body: { resolved },
    });
  const remove = (user: SessionUser, id: string, on = documentId) =>
    call(harness, 'DELETE', `/documents/${on}/comments/${id}`, { user });

  it('lets a commenter close and delete their own, and nobody else’s', async () => {
    const own = (await say(THEO, 'mine')).body.id;
    const other = (await say(IRIS, 'hers')).body.id;

    expect((await settle(THEO, other, true)).status).toBe(403);
    expect((await remove(THEO, other)).status).toBe(403);

    expect((await settle(THEO, own, true)).body.resolvedByName).toBe(THEO.name);
    expect((await remove(THEO, own)).status).toBe(200);
    expect((await list(IRIS)).body.map((row) => row.body)).toEqual(['hers']);
  });

  it('lets an editor close anybody’s but delete only their own', async () => {
    const id = (await say(IRIS, 'check this')).body.id;
    await setRole(THEO, 'EDITOR');

    expect((await settle(THEO, id, true)).body.resolvedByName).toBe(THEO.name);
    expect((await remove(THEO, id)).status).toBe(403);
  });

  it('keeps who closed it first, and opens it again clean', async () => {
    const id = (await say(THEO, 'once')).body.id;
    const first = (await settle(THEO, id, true)).body;
    const again = (await settle(IRIS, id, true)).body;
    expect(again.resolvedByName).toBe(THEO.name);
    expect(again.resolvedAt).toBe(first.resolvedAt);

    const reopened = (await settle(IRIS, id, false)).body;
    expect(reopened).toMatchObject({ resolvedAt: null, resolvedByName: null });
  });

  it('does not let an owner reach a comment through a document of their own', async () => {
    const id = (await say(IRIS, 'here')).body.id;
    const elsewhere = await createDocument(harness, MARA, uniqueTitle('Elsewhere'));
    documents.push(elsewhere);

    expect((await remove(MARA, id, elsewhere)).status).toBe(404);
    expect(await harness.db.comment.count({ where: { id } })).toBe(1);
  });
});
