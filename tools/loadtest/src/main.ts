// Load test of the ingestion endpoint: measures the ACK latency of POST /in/{sourceSlug} under the
// NFR1 conditions (docs/PRD.md#nfr1-measurement-conditions). Pipeline position: in front of
// ingest, playing a busy provider. Run: pnpm loadtest  (with the api, worker and receiver running)
//
//   --url <base>          base URL of the api (default: http://localhost:<PORT>)
//   --source <slug>       source to post to (default: loadtest, created by the seed)
//   --connections <n>     concurrent connections (default: 10)
//   --warmup <seconds>    warm-up run, not measured (default: 5)
//   --duration <seconds>  measured run (default: 30)
//
// Every request carries a fresh webhook-id and a valid Standard Webhooks signature over a 1 KiB
// JSON body, so each one goes the whole way: verify, rate limit, insert, enqueue.
import { randomUUID } from 'node:crypto';
import { cpus, release, totalmem, version as osVersion } from 'node:os';
import { parseArgs } from 'node:util';
import autocannon from 'autocannon';
import type { Instance, Result } from 'autocannon';
import {
  decryptSecret,
  loadDotEnvFile,
  parseEnv,
  parseMasterKey,
  signStandardWebhook,
} from '@hdl/core';
import { createPrismaClient } from '@hdl/database';

const { values: flags } = parseArgs({
  options: {
    url: { type: 'string' },
    source: { type: 'string', default: 'loadtest' },
    connections: { type: 'string', default: '10' },
    warmup: { type: 'string', default: '5' },
    duration: { type: 'string', default: '30' },
  },
});

loadDotEnvFile();
const env = parseEnv();
const baseUrl = flags.url ?? `http://localhost:${env.PORT}`;
const connections = Number(flags.connections);
const BODY_BYTES = 1024;
const P95_TARGET_MS = 20;

/** Reads the source's encrypted secret from Postgres and decrypts it, as send-webhook does. */
async function readSecret(slug: string): Promise<string> {
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const source = await prisma.source.findUnique({ where: { slug } });
    if (!source?.secretEnc || source.verificationMode !== 'standard-webhooks') {
      throw new Error(`No standard-webhooks source "${slug}" with a secret. Run: pnpm db:seed`);
    }
    return decryptSecret(source.secretEnc, parseMasterKey(env.SECRETS_MASTER_KEY), {
      tenantId: source.tenantId,
      purpose: 'source-secret',
    });
  } finally {
    await prisma.$disconnect();
  }
}

/** A JSON body of exactly BODY_BYTES bytes: an order event padded with a filler field. */
function makeBody(): string {
  const base = { type: 'order.created', data: { id: `ord_${randomUUID()}`, amount: 250 } };
  const empty = JSON.stringify({ ...base, padding: '' });
  return JSON.stringify({ ...base, padding: 'x'.repeat(BODY_BYTES - Buffer.byteLength(empty)) });
}

// LEARN: nearest-rank percentile. p95 is the sample at rank ceil(0.95 * n) of the sorted times,
// a time that was really measured. A histogram rounded to whole ms could flip a pass near the
// 20 ms target. See docs/PRD.md#nfr1-measurement-conditions
/** The value below which `fraction` of the sorted samples fall (nearest-rank method). */
function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

interface Run {
  result: Result;
  /** Every response time of the run, in milliseconds, sorted. */
  latencies: number[];
}

function run(secret: string, seconds: number): Promise<Run> {
  const latencies: number[] = [];
  return new Promise((resolve, reject) => {
    const instance: Instance = autocannon(
      {
        url: `${baseUrl}/in/${flags.source}`,
        method: 'POST',
        connections,
        duration: seconds,
        requests: [
          {
            // Called before every request: a new id and timestamp, so no request is a duplicate
            // and every signature is checked for real.
            setupRequest: (request) => {
              const id = `msg_${randomUUID()}`;
              const body = makeBody();
              const timestampSeconds = Math.floor(Date.now() / 1000);
              return {
                ...request,
                body,
                headers: {
                  'content-type': 'application/json',
                  'webhook-id': id,
                  'webhook-timestamp': String(timestampSeconds),
                  'webhook-signature': signStandardWebhook({ secret, id, timestampSeconds, body }),
                },
              };
            },
          },
        ],
      },
      (error, result) => {
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve({ result, latencies: latencies.sort((a, b) => a - b) });
      },
    );
    // autocannon's own percentiles jump from p90 to p97.5 (resolved item U11 in docs/PLAN.md),
    // so the exact p95 is computed from the response times it reports for each request.
    instance.on('response', (_client, _statusCode, _bytes, responseTime) => {
      latencies.push(responseTime);
    });
  });
}

const round = (value: number) => Math.round(value * 100) / 100;

async function main(): Promise<void> {
  const secret = await readSecret(flags.source);
  const warmupSeconds = Number(flags.warmup);
  const durationSeconds = Number(flags.duration);

  console.log(`Target   ${baseUrl}/in/${flags.source}`);
  console.log(`Load     ${connections} connections, ${BODY_BYTES} B body, fresh id + signature`);
  console.log(`Warm-up  ${warmupSeconds} s (not measured)`);
  await run(secret, warmupSeconds);

  console.log(`Measured ${durationSeconds} s`);
  const { result, latencies } = await run(secret, durationSeconds);
  console.log(autocannon.printResult(result));

  const p50 = percentile(latencies, 0.5);
  const p95 = percentile(latencies, 0.95);
  const p99 = percentile(latencies, 0.99);
  const non2xx = result.non2xx + result.errors + result.timeouts;
  const cpu = cpus()[0]?.model.trim() ?? 'unknown CPU';
  const machine = `${cpu}, ${cpus().length} logical cores, ${Math.round(totalmem() / 2 ** 30)} GiB RAM, ${osVersion()} (${release()}), Node ${process.version}`;

  console.log('Summary');
  console.log(`  Machine         ${machine}`);
  console.log(
    `  Requests        ${result.requests.total} (${round(result.requests.average)} req/s)`,
  );
  console.log(`  Non-2xx/errors  ${non2xx}`);
  console.log(`  p50 / p95 / p99 ${round(p50)} / ${round(p95)} / ${round(p99)} ms (exact)`);
  console.log(`  p97.5 (autocannon) ${result.latency.p97_5} ms, max ${result.latency.max} ms`);
  const passed = p95 < P95_TARGET_MS && non2xx === 0;
  console.log(
    `  NFR1            ${passed ? 'PASS' : 'FAIL'} (p95 < ${P95_TARGET_MS} ms, no non-2xx)`,
  );
  console.log('');
  console.log('README row:');
  console.log(
    `| ${new Date().toLocaleDateString('sv-SE')} | ${round(p50)} ms | ${round(p95)} ms | ${round(p99)} ms | ${round(result.requests.average)} | ${non2xx} | ${machine} |`,
  );
  if (!passed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
