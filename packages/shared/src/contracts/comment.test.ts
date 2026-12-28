import { describe, expect, it } from 'vitest';

import { COMMENT_MAX, QUOTE_MAX, createCommentSchema } from './comment';

describe('createCommentSchema', () => {
  it('trims the comment and refuses an empty one', () => {
    expect(createCommentSchema.parse({ body: '  Is this right?\n' }).body).toBe('Is this right?');
    expect(createCommentSchema.safeParse({ body: ' \n ' }).success).toBe(false);
    expect(createCommentSchema.safeParse({ body: 'x'.repeat(COMMENT_MAX + 1) }).success).toBe(
      false,
    );
  });

  it('drops the one character Postgres cannot store', () => {
    expect(createCommentSchema.parse({ body: 'a\u0000b', quote: 'c\u0000d' })).toEqual({
      body: 'ab',
      quote: 'cd',
    });
    expect(createCommentSchema.safeParse({ body: '\u0000' }).success).toBe(false);
  });

  it('keeps a quote on one line and cuts a long selection instead of refusing it', () => {
    expect(createCommentSchema.parse({ body: 'x', quote: ' one\n\n two ' }).quote).toBe('one two');
    expect(createCommentSchema.parse({ body: 'x', quote: 'y'.repeat(900) }).quote).toHaveLength(
      QUOTE_MAX,
    );
  });

  it('reads a missing, null or blank quote as no quote', () => {
    for (const quote of [undefined, null, '', '  ']) {
      expect(createCommentSchema.parse({ body: 'x', quote }).quote).toBeNull();
    }
  });
});
