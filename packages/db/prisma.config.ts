import { defineConfig } from 'prisma/config';

/** Read by the Prisma CLI only. The apps connect through src/client.ts. */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.mts' },
  // The direct connection: migrations cannot run through a transaction-mode pooler.
  //
  // Not the `env()` helper: it throws when the name is unset, and `generate` runs
  // in image builds that have no database.
  datasource: { url: process.env.DIRECT_DATABASE_URL },
});
