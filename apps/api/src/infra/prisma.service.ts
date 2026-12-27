/**
 * The Prisma client, as a Nest provider with a real lifecycle.
 *
 * `onModuleInit` runs a query. Prisma's default is to connect on the
 * first query, which turns "the database is unreachable" into an error on
 * whichever request happened to arrive first: a user-facing 500 for an
 * operational fact that was true before the process started. Asking at boot
 * means the process fails to start instead, with the reason in the message.
 *
 * `onApplicationShutdown` disconnects once the last request is answered, so a
 * `SIGTERM` returns the pool rather than leaving Postgres to time the connections out.
 *
 * **What this client is never used for.** It writes `documents.state` and
 * `document_updates` in exactly no place, because those belong to `apps/sync`
 * (docs/SPECS.md 2.2). That is not a convention here: `@docs/db/documents`
 * publishes no `require` condition, so the repository that owns those writes
 * cannot even be resolved from this CommonJS package.
 */
import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { createPrismaClient, pingDatabase, type PrismaClient } from '@docs/db';

import { API_CONFIG, type ApiConfig } from '../config/config';

@Injectable()
export class PrismaService implements OnModuleInit, OnApplicationShutdown {
  readonly client: PrismaClient;

  // A plain constructor parameter, not `import type`. `emitDecoratorMetadata`
  // writes the constructor's parameter types at compile time and Nest resolves
  // dependencies from them; an `import type` erases the class, the metadata
  // records `undefined`, and injection fails at runtime with an error pointing
  // nowhere near the import. See docs/CODESTYLE.md.
  constructor(@Inject(API_CONFIG) config: ApiConfig) {
    // Composition rather than `extends PrismaClient`: `createPrismaClient` is the
    // one place that knows how a client is built.
    this.client = createPrismaClient({ url: config.databaseUrl });
  }

  async onModuleInit(): Promise<void> {
    await pingDatabase(this.client);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.$disconnect();
  }
}
