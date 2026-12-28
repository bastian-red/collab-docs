'use client';

import { COMMENT_MAX, QUOTE_MAX, relativeTime, type Comment } from '@docs/shared';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';

import {
  createCommentAction,
  deleteCommentAction,
  listCommentsAction,
  resolveCommentAction,
  type Result,
} from '../../app/(app)/actions';
import { reach } from '../../lib/reach';

/** Often enough to follow a conversation, and only while the panel is on screen. */
const REFRESH_MS = 8_000;

interface CommentDrawerProps {
  readonly documentId: string;
  readonly shareToken: string | null;
  /** The words selected in the document, which the next comment will be about. */
  readonly quote: string | null;
  readonly onClearQuote: () => void;
  readonly canResolveAny: boolean;
  readonly canDeleteAny: boolean;
  readonly onClose: () => void;
}

export function CommentDrawer({
  documentId,
  shareToken,
  quote,
  onClearQuote,
  canResolveAny,
  canDeleteAny,
  onClose,
}: CommentDrawerProps) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [pending, startTransition] = useTransition();
  const heading = useRef<HTMLHeadingElement>(null);
  // Counts the writes, so a list asked for before one of them is not painted over it.
  const writes = useRef(0);

  const load = useCallback(
    async (quiet: boolean) => {
      const before = writes.current;
      const result = await reach(() => listCommentsAction(documentId, shareToken));
      if (writes.current !== before) return;
      if (result.ok) setComments(result.value);
      // A refresh nobody asked for keeps what is on screen, and the next one tries again.
      else if (!quiet) setError(result.message);
    },
    [documentId, shareToken],
  );

  useEffect(() => {
    heading.current?.focus();
    startTransition(() => load(false));
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const draft = body.trim() !== '';
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Not over a half-written comment: Escape would throw it away.
      if (event.key === 'Escape' && !draft) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, onClose]);

  const run = <T,>(work: () => Promise<Result<T>>, apply: (value: T) => void) => {
    setError(null);
    startTransition(async () => {
      const result = await reach(work);
      writes.current += 1;
      if (result.ok) apply(result.value);
      else setError(result.message);
    });
  };

  const add = () =>
    run(
      () => createCommentAction(documentId, body, quote, shareToken),
      (comment) => {
        setComments((all) => [...(all ?? []), comment]);
        setBody('');
        onClearQuote();
      },
    );

  const settle = (comment: Comment, resolved: boolean) =>
    run(
      () => resolveCommentAction(documentId, comment.id, resolved, shareToken),
      (next) => {
        setComments((all) => (all ?? []).map((entry) => (entry.id === next.id ? next : entry)));
        // The button pressed moved to the other list with its comment.
        heading.current?.focus();
      },
    );

  const remove = (comment: Comment) => {
    if (!window.confirm('Delete this comment for everybody? It cannot be brought back.')) return;
    run(
      () => deleteCommentAction(documentId, comment.id, shareToken),
      (id) => {
        setComments((all) => (all ?? []).filter((entry) => entry.id !== id));
        heading.current?.focus();
      },
    );
  };

  const open = comments?.filter((comment) => comment.resolvedAt === null) ?? [];
  const resolved = comments?.filter((comment) => comment.resolvedAt !== null) ?? [];
  const entry = (comment: Comment) => (
    <CommentEntry
      key={comment.id}
      comment={comment}
      pending={pending}
      onSettle={comment.mine || canResolveAny ? settle : null}
      onRemove={comment.mine || canDeleteAny ? remove : null}
    />
  );

  return (
    <aside className="drawer" aria-labelledby="comments-heading">
      <div className="drawer-head">
        <h2 id="comments-heading" className="drawer-title" tabIndex={-1} ref={heading}>
          Comments
        </h2>
        <button type="button" className="button button-quiet" onClick={onClose}>
          Close
        </button>
      </div>

      <form
        className="comment-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft) add();
        }}
      >
        {quote === null ? (
          <p className="muted">Select words in the document to comment on them.</p>
        ) : (
          <div className="comment-about">
            <blockquote className="comment-quote">{quote.slice(0, QUOTE_MAX)}</blockquote>
            <button type="button" className="button button-quiet" onClick={onClearQuote}>
              Comment on the whole document
            </button>
          </div>
        )}
        <label className="field">
          <span className="field-label">New comment</span>
          <textarea
            className="field-input comment-input"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={COMMENT_MAX}
            rows={3}
            required
          />
        </label>
        <button className="button button-primary" type="submit" disabled={pending || !draft}>
          Comment
        </button>
      </form>

      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {comments === null && error !== null ? (
        <button
          type="button"
          className="button button-quiet drawer-retry"
          onClick={() => {
            setError(null);
            startTransition(() => load(false));
          }}
        >
          Try again
        </button>
      ) : comments === null ? (
        <p className="muted" aria-busy="true">
          Loading comments
        </p>
      ) : (
        <>
          {open.length === 0 ? (
            <p className="muted">No open comments.</p>
          ) : (
            <ol className="comments" aria-label="Open comments">
              {open.map(entry)}
            </ol>
          )}
          {resolved.length === 0 ? null : (
            <details>
              <summary>Resolved ({resolved.length})</summary>
              <ol className="comments" aria-label="Resolved comments">
                {resolved.map(entry)}
              </ol>
            </details>
          )}
        </>
      )}
    </aside>
  );
}

function CommentEntry({
  comment,
  pending,
  onSettle,
  onRemove,
}: {
  readonly comment: Comment;
  readonly pending: boolean;
  readonly onSettle: ((comment: Comment, resolved: boolean) => void) | null;
  readonly onRemove: ((comment: Comment) => void) | null;
}) {
  const by = comment.authorName ?? 'Somebody who left';
  const isOpen = comment.resolvedAt === null;
  const which = <span className="sr-only"> the comment by {by}</span>;
  return (
    <li className="comment">
      <p>
        <span className="comment-author">{by}</span>{' '}
        <time className="muted" dateTime={comment.createdAt}>
          {relativeTime(new Date(comment.createdAt), Date.now())}
        </time>
      </p>
      {comment.quote === null ? null : (
        <blockquote className="comment-quote">{comment.quote}</blockquote>
      )}
      <p className="comment-body">{comment.body}</p>
      {isOpen ? null : (
        <p className="muted">
          Resolved{comment.resolvedByName === null ? '' : ` by ${comment.resolvedByName}`}
        </p>
      )}
      {onSettle === null && onRemove === null ? null : (
        <div className="comment-actions">
          {onSettle === null ? null : (
            <button
              type="button"
              className="button button-quiet"
              disabled={pending}
              onClick={() => onSettle(comment, isOpen)}
            >
              {isOpen ? 'Resolve' : 'Open again'}
              {which}
            </button>
          )}
          {onRemove === null ? null : (
            <button
              type="button"
              className="button button-danger-quiet"
              disabled={pending}
              onClick={() => onRemove(comment)}
            >
              Delete
              {which}
            </button>
          )}
        </div>
      )}
    </li>
  );
}
