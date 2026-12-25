import { defineConfig } from 'vitest/config';

/**
 * The API's integration lane: the real Nest graph, the real Postgres, the real
 * Redis.
 *
 * A separate config and a separate directory from `src/`, so `pnpm test` -- the
 * gate lane, which runs on every commit and must stay fast and never flaky --
 * cannot pick these up. `./scripts/integration.sh` is the only thing that knows
 * how to bring the datastores up and seed them.
 *
 * The application is booted IN PROCESS rather than as a child, because the thing
 * under test is the module graph: the global guard being default-closed, the
 * error filter's mapping, an ownership transfer that is really one transaction.
 * A child process would test the same code through one more layer of guessing
 * about why it failed.
 *
 * ---------------------------------------------------------------------------
 * Why the decorator options are spelled out
 *
 * Nest resolves a constructor dependency from the metadata TypeScript writes under
 * `emitDecoratorMetadata`. Without it every injected class arrives as `undefined`
 * and the first guard that touches one throws. Vitest takes compiler options from
 * the tsconfig that includes a file, and tsconfig.json leaves the tests out, so the
 * two options `nest build` compiles with are repeated here.
 */
export default defineConfig({
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One file at a time. These tests write to a shared database, and two files
    // racing on the same seeded rows would make every failure a question about
    // ordering rather than about behaviour.
    fileParallelism: false,
  },
});
