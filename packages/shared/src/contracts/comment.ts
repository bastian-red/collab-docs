import { z } from 'zod';

import { idSchema, instantSchema } from './primitives';

export const COMMENT_MAX = 2000;
export const QUOTE_MAX = 300;
/** Open and resolved together. The panel reads them all at once, so there is an end. */
export const MAX_COMMENTS = 500;

/** Postgres text cannot hold U+0000, and would answer a pasted one with an error page. */
const withoutNul = (value: string): string => value.replaceAll('\u0000', '');

/**
 * What the comment is about, copied out of the document when it was written.
 *
 * A copy and not a range: other people keep editing the text underneath, and a copy still
 * says what was meant after the sentence is rewritten or gone.
 */
export const quoteSchema = z
  .string()
  .transform((value) => withoutNul(value).replace(/\s+/gu, ' ').trim().slice(0, QUOTE_MAX))
  .nullable()
  .optional()
  .transform((value) => (value === undefined || value === '' ? null : value));

export const createCommentSchema = z.object({
  body: z.string().transform(withoutNul).pipe(z.string().trim().min(1).max(COMMENT_MAX)),
  quote: quoteSchema,
});

export const commentSchema = z.object({
  id: idSchema,
  body: z.string(),
  quote: z.string().nullable(),
  /** Null once the person's account is gone. The comment stays. */
  authorName: z.string().nullable(),
  /** Whether the caller wrote it. Decided by the API, which knows who is asking. */
  mine: z.boolean(),
  resolvedAt: instantSchema.nullable(),
  resolvedByName: z.string().nullable(),
  createdAt: instantSchema,
});

export const resolveCommentSchema = z.object({ resolved: z.boolean() });

export type Comment = z.infer<typeof commentSchema>;
export type CreateCommentInput = z.infer<typeof createCommentSchema>;
