/**
 * Comments beside a document.
 *
 * They live here and not in the Yjs stream on purpose. A commenter's socket is read-only,
 * which is what makes "a commenter cannot edit" true at the one place that matters; letting
 * them write a comment through that stream would mean opening it.
 */
import { Injectable } from '@nestjs/common';
import { DomainError, MAX_COMMENTS, can, type Action, type CreateCommentInput } from '@docs/shared';

import { AccessService } from '../access/access.service';
import { PrismaService } from '../infra/prisma.service';
import { presentComment, type CommentWire } from '../documents/presenters';

const COMMENT_SELECT = {
  id: true,
  body: true,
  quote: true,
  authorId: true,
  author: { select: { name: true } },
  resolvedAt: true,
  resolvedBy: { select: { name: true } },
  createdAt: true,
} as const;

interface Caller {
  readonly documentId: string;
  readonly userId: string;
  readonly shareToken: string | null;
}

@Injectable()
export class CommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async list(caller: Caller): Promise<CommentWire[]> {
    await this.access.require(caller, 'comment.read');
    const rows = await this.prisma.client.comment.findMany({
      where: { documentId: caller.documentId },
      select: COMMENT_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => presentComment(row, caller.userId));
  }

  async create(caller: Caller, input: CreateCommentInput): Promise<CommentWire> {
    await this.access.require(caller, 'comment.create');
    const count = await this.prisma.client.comment.count({
      where: { documentId: caller.documentId },
    });
    if (count >= MAX_COMMENTS) {
      throw new DomainError(
        'CONFLICT',
        `This document already has ${MAX_COMMENTS} comments. Delete some that are done first.`,
      );
    }
    const row = await this.prisma.client.comment.create({
      data: {
        documentId: caller.documentId,
        authorId: caller.userId,
        body: input.body,
        quote: input.quote,
      },
      select: COMMENT_SELECT,
    });
    return presentComment(row, caller.userId);
  }

  async resolve(caller: Caller, commentId: string, resolved: boolean): Promise<CommentWire> {
    await this.requireOwnOr(caller, commentId, 'comment.resolve');
    // Only from the other state, so a second click keeps the name of who resolved it first.
    await this.prisma.client.comment.updateMany({
      where: { id: commentId, resolvedAt: resolved ? null : { not: null } },
      data: resolved
        ? { resolvedAt: new Date(), resolvedById: caller.userId }
        : { resolvedAt: null, resolvedById: null },
    });
    const row = await this.prisma.client.comment.findUnique({
      where: { id: commentId },
      select: COMMENT_SELECT,
    });
    if (row === null) throw gone();
    return presentComment(row, caller.userId);
  }

  async remove(caller: Caller, commentId: string): Promise<{ id: string }> {
    await this.requireOwnOr(caller, commentId, 'comment.delete');
    await this.prisma.client.comment.deleteMany({ where: { id: commentId } });
    return { id: commentId };
  }

  /** Whoever wrote it, while they may still read it here; or a role that covers everybody's. */
  private async requireOwnOr(caller: Caller, commentId: string, action: Action): Promise<void> {
    const access = await this.access.require(caller, 'comment.create');
    const row = await this.prisma.client.comment.findUnique({
      where: { id: commentId },
      select: { documentId: true, authorId: true },
    });
    // The document is part of the question. Without it, being an owner anywhere would be
    // enough to delete a comment on a document one cannot open.
    if (row === null || row.documentId !== caller.documentId) throw gone();
    if (row.authorId !== caller.userId && !can(access.role, action)) {
      throw new DomainError('FORBIDDEN', 'Only its author can do that to this comment.');
    }
  }
}

function gone(): DomainError {
  return new DomainError('NOT_FOUND', 'That comment is no longer there.');
}
