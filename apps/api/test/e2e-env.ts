// Where the end-to-end tests keep their data: a database and a Redis index of their own.
// The e2e tests run the real worker as a separate process, with its sweeper scanning every
// tenant. Pointed at hookdeck_test, that sweeper would pick up and deliver the rows of the
// integration tests running at the same time. So the e2e run gets `hookdeck_e2e` and Redis
// index 2, derived from the integration URLs so CI needs no extra variables.
// See docs/TESTING.md#end-to-end-tests

export const E2E_DATABASE_NAME = 'hookdeck_e2e';
export const E2E_REDIS_INDEX = 2;

export function e2eUrls(source: Record<string, string | undefined>): {
  DATABASE_URL: string;
  REDIS_URL: string;
} {
  const database = new URL(
    source.DATABASE_URL ?? 'postgresql://hookdeck:hookdeck@localhost:5432/hookdeck_test',
  );
  database.pathname = `/${E2E_DATABASE_NAME}`;
  const redis = new URL(source.REDIS_URL ?? 'redis://localhost:6379/1');
  redis.pathname = `/${E2E_REDIS_INDEX}`;
  return { DATABASE_URL: database.toString(), REDIS_URL: redis.toString() };
}
