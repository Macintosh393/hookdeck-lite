// Integration and end-to-end tests for @hdl/api, against the real Postgres and Redis from docker
// compose. See docs/TESTING.md#getting-postgres-and-redis and docs/TESTING.md#end-to-end-tests
//
// Two projects:
// - integration: the app in this process, files in parallel, database hookdeck_test.
// - e2e: the app plus the worker as a separate process. Files run one at a time, after the
//   integration project, against a database and Redis index of their own (test/e2e-env.ts).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { e2eUrls } from './test/e2e-env.js';

// `.env.test` points at the test database and Redis index 1. Variables that are already set
// (for example by CI) win, because loadEnvFile never overwrites an existing variable.
const envFile = resolve(import.meta.dirname, '../../.env.test');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    // `pnpm test:integration` passes --coverage. The unit tests run here too, so the number
    // covers both levels. Thresholds: docs/TESTING.md#coverage-targets. The worker process the
    // e2e tests spawn is not measured; the worker's own integration run measures that code.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/main.ts'],
      reporter: ['text-summary', 'html'],
      thresholds: { lines: 75, branches: 65 },
    },
    projects: [
      {
        test: {
          name: 'integration',
          include: ['src/**/*.test.ts', 'test/**/*.int.test.ts'],
          // Checks that Postgres and Redis answer and applies migrations to the test database, once.
          globalSetup: ['test/global-setup.ts'],
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['test/**/*.e2e.test.ts'],
          // Creates, migrates and empties the e2e database.
          globalSetup: ['test/e2e-global-setup.ts'],
          env: e2eUrls(process.env),
          // Each file runs its own worker process whose sweeper scans every tenant, so two
          // files at once would deliver each other's rows. One at a time, after the integration
          // project, so the timing assertions do not compete with 150 other tests for the CPU.
          fileParallelism: false,
          sequence: { groupOrder: 1 },
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
