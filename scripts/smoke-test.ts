// Smoke test of a running deployment: the probes answer, the API key works, and one signed webhook
// goes all the way to SUCCEEDED. Run after every deploy. Run: pnpm smoke-test [flags]
//
//   --url <base>       base URL of the api (default: http://localhost:<PORT>)
//   --api-key <key>    management API key (default: SEED_API_KEY)
//   --source <slug>    source to post to (default: demo-orders, created by the seed)
//   --secret <whsec>   the source's secret; if omitted it is read from the database and decrypted
//   --timeout <s>      how long to wait for the api to wake (a free api sleeps), and then again
//                      for the delivery (default: 90 each)
//
// Exits with code 1 and says which step failed.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  decryptSecret,
  loadDotEnvFile,
  parseEnv,
  parseMasterKey,
  signStandardWebhook,
} from '@hdl/core';
import { createPrismaClient } from '@hdl/database';
import type { EventDetail, IngestResponse, Whoami } from '@hdl/shared';

const { values: flags } = parseArgs({
  options: {
    url: { type: 'string' },
    'api-key': { type: 'string' },
    source: { type: 'string', default: 'demo-orders' },
    secret: { type: 'string' },
    timeout: { type: 'string', default: '90' },
  },
});

loadDotEnvFile();
const env = parseEnv();
const baseUrl = (flags.url ?? `http://localhost:${env.PORT}`).replace(/\/+$/, '');
const apiKey = flags['api-key'] ?? env.SEED_API_KEY;
const timeoutMs = Number(flags.timeout) * 1000;

async function readSecret(slug: string): Promise<string> {
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const source = await prisma.source.findUnique({ where: { slug } });
    if (!source?.secretEnc) throw new Error(`No source "${slug}" with a secret in the database`);
    return decryptSecret(source.secretEnc, parseMasterKey(env.SECRETS_MASTER_KEY), {
      tenantId: source.tenantId,
      purpose: 'source-secret',
    });
  } finally {
    await prisma.$disconnect();
  }
}

function step(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name.padEnd(22)} ${detail}`);
  if (!ok) throw new Error(`Smoke test failed at: ${name}`);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  if (!apiKey) throw new Error('Pass --api-key or set SEED_API_KEY');
  const auth = { authorization: `Bearer ${apiKey}` };

  // A free Render api sleeps after 15 idle minutes and takes about a minute to wake: retry /health.
  let health: Response | null = null;
  const wakeDeadline = Date.now() + timeoutMs;
  while (Date.now() < wakeDeadline) {
    health = await fetch(`${baseUrl}/health`).catch(() => null);
    if (health?.status === 200) break;
    await wait(2000);
  }
  step('GET /health', health?.status === 200, String(health?.status ?? 'no answer'));

  const ready = await fetch(`${baseUrl}/ready`);
  step('GET /ready', ready.status === 200, JSON.stringify(await ready.json()));

  const whoami = await fetch(`${baseUrl}/api/v1/whoami`, { headers: auth });
  const who = whoami.status === 200 ? ((await whoami.json()) as Whoami) : null;
  step('GET /api/v1/whoami', who !== null, who ? who.tenant.name : String(whoami.status));

  const secret = flags.secret ?? (await readSecret(flags.source));
  const id = `msg_${randomUUID()}`;
  const timestampSeconds = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ type: 'order.created', data: { id: 'smoke', amount: 250 } });
  const ingest = await fetch(`${baseUrl}/in/${flags.source}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(timestampSeconds),
      'webhook-signature': signStandardWebhook({ secret, id, timestampSeconds, body }),
    },
    body,
  });
  const accepted = (await ingest.json()) as IngestResponse;
  step(`POST /in/${flags.source}`, ingest.status === 202, `${ingest.status} ${accepted.id}`);

  // Its own deadline: a slow wake-up above must not use up the time the delivery gets.
  let event: EventDetail | null = null;
  const deliveryDeadline = Date.now() + timeoutMs;
  while (Date.now() < deliveryDeadline) {
    // A failed request or a non-200 answer (the api restarting, say) is retried, not parsed.
    const response = await fetch(`${baseUrl}/api/v1/events/${accepted.id}`, {
      headers: auth,
    }).catch(() => null);
    if (response?.status === 200) {
      event = (await response.json()) as EventDetail;
      const settled = event.deliveries.every(
        (d) => d.status === 'SUCCEEDED' || d.status === 'DEAD',
      );
      if (event.status === 'FANNED_OUT' && event.deliveries.length > 0 && settled) break;
    }
    await wait(500);
  }
  const statuses = event?.deliveries.map((d) => d.status) ?? [];
  step(
    'delivered',
    statuses.length > 0 && statuses.every((s) => s === 'SUCCEEDED'),
    `event ${event?.status ?? 'unknown'}, deliveries [${statuses.join(', ')}]`,
  );
  console.log('Smoke test passed.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
