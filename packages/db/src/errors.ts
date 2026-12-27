/**
 * Classifying a database error.
 *
 * Pure functions over an error shape, so they are unit tested here without a
 * database. The constraints themselves are exercised by the integration lane,
 * which has one.
 */
import {
  PG_CHECK_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  PRISMA_NOT_FOUND,
} from './constraints';

/**
 * The Postgres error behind a Prisma one.
 *
 * Prisma's own code depends on how the write was made: `P2002` for a unique
 * violation from the typed client, `P2010` for the same violation from
 * `$queryRaw`, `P2039` for a CHECK. The driver's error is in one place under all
 * of them, with the SQLSTATE and a message that quotes the constraint name.
 *
 * Structural rather than `instanceof`: a second copy of the generated client
 * makes `instanceof` false for an error that is otherwise identical.
 */
function postgresError(error: unknown): { code?: string; message: string } {
  const cause = (
    error as {
      meta?: {
        driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } };
      };
    } | null
  )?.meta?.driverAdapterError?.cause;
  return { code: cause?.originalCode, message: cause?.originalMessage ?? '' };
}

/** Whether the error names a specific constraint. */
export function violatedConstraint(error: unknown, name: string): boolean {
  return postgresError(error).message.includes(`"${name}"`);
}

/** Whether this error is THAT unique index. The one function a catch block should use. */
export function violatedUniqueIndex(error: unknown, name: string): boolean {
  return isUniqueViolation(error) && violatedConstraint(error, name);
}

export function isUniqueViolation(error: unknown): boolean {
  return postgresError(error).code === PG_UNIQUE_VIOLATION;
}

export function isCheckViolation(error: unknown): boolean {
  return postgresError(error).code === PG_CHECK_VIOLATION;
}

export function isForeignKeyViolation(error: unknown): boolean {
  return postgresError(error).code === PG_FOREIGN_KEY_VIOLATION;
}

export function isNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === PRISMA_NOT_FOUND;
}

/**
 * Postgres did not answer, as opposed to refusing what was asked. A connection that
 * drops under a query arrives as `pg`'s own error, with no code.
 *
 * 57P01 to 57P03 are a server that is stopping or starting; 53300 is one with no
 * connection to spare.
 */
export function isUnavailable(error: unknown): boolean {
  const e = error as {
    code?: string;
    message?: string;
    meta?: { driverAdapterError?: { cause?: { kind?: string } } };
  } | null;
  const kind = e?.meta?.driverAdapterError?.cause?.kind;
  return (
    kind === 'DatabaseNotReachable' ||
    kind === 'ConnectionClosed' ||
    /^(57P0[123]|53300|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)$/u.test(
      postgresError(error).code ?? e?.code ?? '',
    ) ||
    /^(Connection terminated|Client has encountered a connection error)/u.test(e?.message ?? '')
  );
}
