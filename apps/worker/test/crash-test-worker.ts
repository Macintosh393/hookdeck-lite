// A worker process for the crash test (NFR2, apps/api/test/resilience.e2e.test.ts). It is the
// real worker (startWorker, the same as src/main.ts) with shorter stalled-job settings, so a job
// orphaned by a killed process is picked up in seconds instead of the production 30 to 60.
// The test kills it with SIGKILL, so it needs no signal handling.
// Usage: node --import tsx test/crash-test-worker.ts '{"lockDuration":4000,"stalledInterval":1000}'
import { parseEnv } from '@hdl/core';
import { startWorker } from '../src/worker-app.js';
import type { StartWorkerOptions } from '../src/worker-app.js';

const stalled = JSON.parse(process.argv[2] ?? '{}') as StartWorkerOptions['stalled'];
await startWorker(parseEnv(), { stalled });
