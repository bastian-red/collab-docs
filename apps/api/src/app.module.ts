/**
 * The application graph.
 *
 * Two global bindings, both arranged so the unsafe direction is the one that
 * needs a decision:
 *
 * - **`SessionGuard` is global.** A route added next year is authenticated unless
 *   somebody writes `@Public()` on it. The opposite arrangement -- a guard
 *   applied per controller -- fails silently in the direction that matters,
 *   because a forgotten decorator is an open endpoint and nothing about the code
 *   looks wrong.
 * - **`ThrottlerGuard` is global.** The general budget applies everywhere; the
 *   auth budget applies only to routes marked `@Budget('auth')`
 *   (`common/throttle.ts` explains why that needs a `skipIf`). `/health` is the
 *   single `@SkipThrottle()`.
 *
 * Guard order is the registration order, and it is deliberate: `SessionGuard`
 * runs first, so the throttler can count a signed-in call against its user. Every
 * signed-in call arrives from the web server's one address, and counting those
 * by address made one busy writer throttle everybody. The token check this puts
 * in front of the throttler is one HMAC.
 *
 * The throttler's storage is Redis rather than the default in-memory one, because
 * a limit that resets when a process restarts, and that counts separately on each
 * replica, is not a limit.
 */
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';

import { API_CONFIG, type ApiConfig } from './config/config';
import { AccessService } from './access/access.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { CommentsController } from './comments/comments.controller';
import { CommentsService } from './comments/comments.service';
import { DocumentsController } from './documents/documents.controller';
import { DocumentsService } from './documents/documents.service';
import { DomainErrorFilter } from './common/domain-error.filter';
import { FoldersController } from './folders/folders.controller';
import { FoldersService } from './folders/folders.service';
import { HealthController } from './health/health.controller';
import { InfraModule } from './infra/infra.module';
import { MembersController } from './members/members.controller';
import { MembersService } from './members/members.service';
import { RedisService } from './infra/redis.service';
import { SessionGuard } from './common/session.guard';
import { FallbackThrottlerStorage, throttlers } from './common/throttle';
import { ShareController, ShareLinksController } from './share-links/share-links.controller';
import { ShareLinksService } from './share-links/share-links.service';
import { VersionsController } from './versions/versions.controller';
import { VersionsService } from './versions/versions.service';

@Module({
  imports: [
    InfraModule,
    ThrottlerModule.forRootAsync({
      inject: [API_CONFIG, RedisService],
      useFactory: (config: ApiConfig, redis: RedisService) => ({
        throttlers: throttlers(config),
        errorMessage: 'Too many requests. Wait a few minutes and try again.',
        storage: new FallbackThrottlerStorage(new ThrottlerStorageRedisService(redis.client)),
      }),
    }),
  ],
  controllers: [
    AuthController,
    CommentsController,
    DocumentsController,
    FoldersController,
    MembersController,
    ShareLinksController,
    ShareController,
    VersionsController,
    HealthController,
  ],
  providers: [
    AccessService,
    AuthService,
    CommentsService,
    DocumentsService,
    FoldersService,
    MembersService,
    ShareLinksService,
    VersionsService,
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: DomainErrorFilter },
  ],
})
export class AppModule {}
