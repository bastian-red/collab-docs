/**
 * `/documents/:documentId/comments`.
 *
 * `?share=` is accepted on every route, because a commenting link is what most commenters
 * arrive with, and a link that says "can comment" has to let them.
 */
import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { createCommentSchema, idSchema, resolveCommentSchema } from '@docs/shared';
import type { SessionUser } from '@docs/shared';
import { z } from 'zod';

import { CurrentUser } from '../common/session.guard';
import { CommentsService } from './comments.service';
import { ZodPipe } from '../common/zod.pipe';
import type { CommentWire } from '../documents/presenters';

const shareQuerySchema = z.object({
  share: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/u)
    .optional(),
});
type ShareQuery = z.infer<typeof shareQuerySchema>;

@Controller('documents/:documentId/comments')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Get()
  list(
    @CurrentUser() user: SessionUser,
    @Param('documentId', new ZodPipe(idSchema)) documentId: string,
    @Query(new ZodPipe(shareQuerySchema)) query: ShareQuery,
  ): Promise<CommentWire[]> {
    return this.comments.list({ documentId, userId: user.id, shareToken: query.share ?? null });
  }

  @Post()
  create(
    @CurrentUser() user: SessionUser,
    @Param('documentId', new ZodPipe(idSchema)) documentId: string,
    @Query(new ZodPipe(shareQuerySchema)) query: ShareQuery,
    @Body(new ZodPipe(createCommentSchema)) input: z.infer<typeof createCommentSchema>,
  ): Promise<CommentWire> {
    return this.comments.create(
      { documentId, userId: user.id, shareToken: query.share ?? null },
      input,
    );
  }

  @Patch(':commentId')
  resolve(
    @CurrentUser() user: SessionUser,
    @Param('documentId', new ZodPipe(idSchema)) documentId: string,
    @Param('commentId', new ZodPipe(idSchema)) commentId: string,
    @Query(new ZodPipe(shareQuerySchema)) query: ShareQuery,
    @Body(new ZodPipe(resolveCommentSchema)) input: z.infer<typeof resolveCommentSchema>,
  ): Promise<CommentWire> {
    return this.comments.resolve(
      { documentId, userId: user.id, shareToken: query.share ?? null },
      commentId,
      input.resolved,
    );
  }

  @Delete(':commentId')
  remove(
    @CurrentUser() user: SessionUser,
    @Param('documentId', new ZodPipe(idSchema)) documentId: string,
    @Param('commentId', new ZodPipe(idSchema)) commentId: string,
    @Query(new ZodPipe(shareQuerySchema)) query: ShareQuery,
  ): Promise<{ id: string }> {
    return this.comments.remove(
      { documentId, userId: user.id, shareToken: query.share ?? null },
      commentId,
    );
  }
}
