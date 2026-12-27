import { describe, expect, it } from 'vitest';

import {
  CHECK_CONSTRAINTS,
  ONE_OWNER_PER_DOCUMENT,
  UNIQUE_INDEXES,
  UPDATE_NOT_EMPTY,
  UPDATE_SEQ_PRIMARY_KEY,
  USER_EMAIL_UNIQUE,
} from './constraints';
import {
  isCheckViolation,
  isForeignKeyViolation,
  isNotFound,
  isUnavailable,
  isUniqueViolation,
  violatedConstraint,
  violatedUniqueIndex,
} from './errors';

/**
 * The errors Prisma 7 really produces, reduced to the fields the predicates read.
 *
 * Each violation was provoked against this schema in a real Postgres and its `meta`
 * copied here. Prisma's own `code` differs between the typed client and raw SQL; the
 * Postgres error under `meta` does not.
 */
const prismaError = (code: string, originalCode: string, originalMessage: string) => ({
  code,
  message: 'Invalid `prisma.model.create()` invocation',
  meta: { driverAdapterError: { cause: { originalCode, originalMessage } } },
});

const unique = (code: string, index: string) =>
  prismaError(code, '23505', `duplicate key value violates unique constraint "${index}"`);

const check = (code: string, constraint: string) =>
  prismaError(
    code,
    '23514',
    `new row for relation "documents" violates check constraint "${constraint}"`,
  );

const foreignKey = prismaError(
  'P2003',
  '23503',
  'insert or update on table "document_updates" violates foreign key constraint "document_updates_document_id_fkey"',
);

const notAnError = [null, undefined, 'P2002', 42, {}, new Error('connect ECONNREFUSED')];

describe('violatedUniqueIndex', () => {
  it.each(Object.values(UNIQUE_INDEXES))('matches %s, typed client and raw SQL', (name) => {
    expect(violatedUniqueIndex(unique('P2002', name), name)).toBe(true);
    expect(violatedUniqueIndex(unique('P2010', name), name)).toBe(true);
  });

  it('does not match a different index', () => {
    const error = unique('P2002', UPDATE_SEQ_PRIMARY_KEY);
    expect(violatedUniqueIndex(error, ONE_OWNER_PER_DOCUMENT)).toBe(false);
    expect(violatedUniqueIndex(error, USER_EMAIL_UNIQUE)).toBe(false);
  });

  it('compares the whole name, so one that starts another does not match it', () => {
    expect(violatedUniqueIndex(unique('P2002', 'users_email_key_old'), USER_EMAIL_UNIQUE)).toBe(
      false,
    );
  });

  it('refuses an error that is not a unique violation', () => {
    expect(violatedUniqueIndex(foreignKey, 'document_updates_document_id_fkey')).toBe(false);
    for (const value of notAnError)
      expect(violatedUniqueIndex(value, USER_EMAIL_UNIQUE)).toBe(false);
  });
});

describe('the kind of violation', () => {
  it.each(Object.values(CHECK_CONSTRAINTS))('reads %s as a CHECK, and names it', (name) => {
    for (const error of [check('P2039', name), check('P2010', name)]) {
      expect(isCheckViolation(error)).toBe(true);
      expect(violatedConstraint(error, name)).toBe(true);
      expect(isUniqueViolation(error)).toBe(false);
    }
  });

  it('tells the three apart', () => {
    expect(isForeignKeyViolation(foreignKey)).toBe(true);
    expect(isForeignKeyViolation(check('P2039', UPDATE_NOT_EMPTY))).toBe(false);
    expect(isUniqueViolation(foreignKey)).toBe(false);
    expect(isCheckViolation(unique('P2002', USER_EMAIL_UNIQUE))).toBe(false);
  });

  it('says no to anything else', () => {
    for (const value of notAnError) {
      expect(isUniqueViolation(value)).toBe(false);
      expect(isCheckViolation(value)).toBe(false);
      expect(isForeignKeyViolation(value)).toBe(false);
      expect(isNotFound(value)).toBe(false);
    }
  });
});

describe('isNotFound', () => {
  it('is P2025 and nothing else', () => {
    expect(isNotFound({ code: 'P2025', meta: { modelName: 'Document' } })).toBe(true);
    expect(isNotFound(unique('P2002', USER_EMAIL_UNIQUE))).toBe(false);
  });
});

describe('isUnavailable', () => {
  const unreachable = { kind: 'DatabaseNotReachable', host: '127.0.0.1', port: 5432 };
  it.each([
    [
      'a refused connection',
      { code: 'P1001', meta: { driverAdapterError: { cause: unreachable } } },
    ],
    [
      'the same from raw SQL',
      { code: 'P2010', meta: { driverAdapterError: { cause: unreachable } } },
    ],
    ['a dropped connection', new Error('Connection terminated unexpectedly')],
    [
      'a server that accepts and never answers',
      new Error('Connection terminated due to connection timeout'),
    ],
    [
      'a transaction whose connection dropped',
      new Error('Client has encountered a connection error and is not queryable'),
    ],
    [
      'a server shutting down',
      prismaError('P2010', '57P01', 'terminating connection due to administrator command'),
    ],
  ])('is %s', (_what, error) => {
    expect(isUnavailable(error)).toBe(true);
  });

  it('is not an answer Postgres gave, nor something else that broke', () => {
    for (const error of [unique('P2002', USER_EMAIL_UNIQUE), new Error('x'), null, 'x'])
      expect(isUnavailable(error)).toBe(false);
  });
});
