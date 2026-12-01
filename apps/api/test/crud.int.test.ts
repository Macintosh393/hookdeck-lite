// Integration tests for the CRUD endpoints of sources, destinations and connections against the
// real Postgres: AC12.1 (operations and pagination), AC12.3 (error shape), AC12.4 (no secrets),
// AC9.1, AC6.2 and SEC-ENC-06, SEC-ENC-07, SEC-SSRF-11 through the HTTP endpoints
// (docs/PRD.md, docs/SECURITY.md#security-test-checklist). Tenant isolation: auth.int.test.ts.
import { decryptSecret, parseMasterKey, signStandardWebhook } from '@hdl/core';
import type {
  Connection,
  Destination,
  DestinationWithSecret,
  ErrorResponse,
  Page,
  Source,
  SourceCreated,
} from '@hdl/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, createTestApp } from './helpers.js';
import type { TestApiKey, TestApp, TestTenant } from './helpers.js';

describe('management CRUD', () => {
  let t: TestApp;
  let tenant: TestTenant;
  let key: TestApiKey;
  let masterKey: Buffer;

  beforeAll(async () => {
    // An empty allowlist, as in production: the SSRF rules apply to every hostname.
    t = await createTestApp({ SSRF_ALLOWLIST: '' });
    tenant = await createTenant(t.prisma, t.env);
    key = await tenant.addApiKey();
    masterKey = parseMasterKey(t.env.SECRETS_MASTER_KEY);
  });

  afterAll(async () => {
    await tenant.remove();
    await t.close();
  });

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    t.app.inject({
      method,
      url,
      headers: key.headers,
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  /** A public IP literal: passes the SSRF rules without a DNS lookup. */
  const PUBLIC_URL = 'https://93.184.216.34/webhooks';

  describe('sources', () => {
    it('AC12.1 creates a standard-webhooks source with the secret sent, and never returns it', async () => {
      const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
      const response = await call('POST', '/api/v1/sources', {
        name: 'Stripe (test)',
        verificationMode: 'standard-webhooks',
        secret,
      });

      expect(response.statusCode).toBe(201);
      const source = response.json<SourceCreated>();
      expect(source).toEqual({
        id: expect.any(String) as string,
        name: 'Stripe (test)',
        slug: expect.stringMatching(/^stripe-test-[a-z0-9]{6}$/) as string,
        enabled: true,
        verificationMode: 'standard-webhooks',
        verificationConfig: { mode: 'standard-webhooks' },
        dedupeHeader: 'webhook-id',
        hasSecret: true,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      expect(response.body).not.toContain(secret);

      // SEC-ENC-06: stored encrypted, bound to this tenant and purpose.
      const row = await t.prisma.source.findUniqueOrThrow({ where: { id: source.id } });
      expect(row.secretEnc).toMatch(/^v1:k1:/);
      expect(row.secretEnc).not.toContain(secret.slice(6));
      expect(
        decryptSecret(row.secretEnc ?? '', masterKey, {
          tenantId: tenant.id,
          purpose: 'source-secret',
        }),
      ).toBe(secret);
    });

    it('generates a standard-webhooks secret when none is sent, and returns it once on create', async () => {
      const response = await call('POST', '/api/v1/sources', {
        name: 'Generated',
        verificationMode: 'standard-webhooks',
      });
      expect(response.statusCode).toBe(201);
      const created = response.json<SourceCreated>();
      expect(created.secret).toMatch(/^whsec_/);

      // The generated secret is the one ingestion verifies with.
      const body = '{"type":"ping"}';
      const id = 'msg_generated_1';
      const timestampSeconds = Math.floor(Date.now() / 1000);
      const ingest = await t.app.inject({
        method: 'POST',
        url: `/in/${created.slug}`,
        headers: {
          'content-type': 'application/json',
          'webhook-id': id,
          'webhook-timestamp': String(timestampSeconds),
          'webhook-signature': signStandardWebhook({
            secret: created.secret ?? '',
            id,
            timestampSeconds,
            body,
          }),
        },
        payload: body,
      });
      expect(ingest.statusCode).toBe(202);

      // Never again: get does not return it.
      const get = await call('GET', `/api/v1/sources/${created.id}`);
      expect(get.json<Source>()).not.toHaveProperty('secret');
      expect(get.body).not.toContain(created.secret ?? 'unreachable');
    });

    it('creates generic-hmac and none sources with the defaults of their mode', async () => {
      const github = await call('POST', '/api/v1/sources', {
        name: 'GitHub',
        verificationMode: 'generic-hmac',
        verificationConfig: {
          mode: 'generic-hmac',
          signatureHeader: 'X-Hub-Signature-256',
          signaturePrefix: 'sha256=',
          signatureEncoding: 'hex',
        },
        secret: 'my-github-webhook-secret',
        dedupeHeader: 'X-GitHub-Delivery',
      });
      expect(github.statusCode).toBe(201);
      expect(github.json<Source>()).toMatchObject({
        verificationMode: 'generic-hmac',
        verificationConfig: { signatureHeader: 'x-hub-signature-256' },
        dedupeHeader: 'x-github-delivery',
        hasSecret: true,
      });
      expect(github.json<SourceCreated>()).not.toHaveProperty('secret');

      const open = await call('POST', '/api/v1/sources', {
        name: 'Open',
        verificationMode: 'none',
      });
      expect(open.statusCode).toBe(201);
      expect(open.json<Source>()).toMatchObject({ dedupeHeader: null, hasSecret: false });
    });

    it('AC12.3 rejects invalid sources with 400 VALIDATION_ERROR naming the field', async () => {
      const cases: Array<[unknown, string]> = [
        [{ verificationMode: 'none' }, 'name'],
        [{ name: 'x', verificationMode: 'carrier-pigeon' }, 'verificationMode'],
        [{ name: 'x', verificationMode: 'none', secret: 's' }, 'secret'],
        [{ name: 'x', verificationMode: 'generic-hmac', secret: 's' }, 'verificationConfig'],
        [{ name: 'x', verificationMode: 'standard-webhooks', secret: 'not-whsec' }, 'secret'],
        [{ name: 'x', verificationMode: 'none', tenantId: 'mine' }, ''],
      ];
      for (const [payload, path] of cases) {
        const response = await call('POST', '/api/v1/sources', payload);
        expect(response.statusCode, JSON.stringify(payload)).toBe(400);
        const { error } = response.json<ErrorResponse>();
        expect(error.code).toBe('VALIDATION_ERROR');
        expect(error.requestId).toBe(response.headers['x-request-id']);
        expect(error.details?.map((detail) => detail.path)).toContain(path);
      }
    });

    it('AC12.1 updates a source, and the change reaches ingestion at once', async () => {
      const created = (
        await call('POST', '/api/v1/sources', { name: 'To disable', verificationMode: 'none' })
      ).json<Source>();
      const send = () =>
        t.app.inject({
          method: 'POST',
          url: `/in/${created.slug}`,
          headers: { 'content-type': 'application/json' },
          payload: '{}',
        });
      expect((await send()).statusCode).toBe(202);

      const response = await call('PATCH', `/api/v1/sources/${created.id}`, {
        enabled: false,
        name: 'Disabled',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<Source>()).toMatchObject({ enabled: false, name: 'Disabled' });
      // This api instance dropped its cache entry, so there is no 30 s delay here.
      expect((await send()).statusCode).toBe(404);
    });

    it('switching the verification mode needs the settings and secret of the new mode', async () => {
      const created = (
        await call('POST', '/api/v1/sources', { name: 'Switch', verificationMode: 'none' })
      ).json<Source>();
      const url = `/api/v1/sources/${created.id}`;

      const noSecret = await call('PATCH', url, { verificationMode: 'standard-webhooks' });
      expect(noSecret.statusCode).toBe(400);
      expect(noSecret.json<ErrorResponse>().error.details?.[0]?.path).toBe('secret');

      const noConfig = await call('PATCH', url, { verificationMode: 'generic-hmac', secret: 'x' });
      expect(noConfig.statusCode).toBe(400);
      expect(noConfig.json<ErrorResponse>().error.details?.[0]?.path).toBe('verificationConfig');

      const ok = await call('PATCH', url, {
        verificationMode: 'standard-webhooks',
        secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json<Source>()).toMatchObject({
        verificationMode: 'standard-webhooks',
        verificationConfig: { mode: 'standard-webhooks' },
        hasSecret: true,
        // Deduplicates like a new standard-webhooks source (SECURITY.md#deduplication).
        dedupeHeader: 'webhook-id',
      });

      const back = await call('PATCH', url, { verificationMode: 'none' });
      expect(back.json<Source>()).toMatchObject({
        verificationMode: 'none',
        hasSecret: false,
        dedupeHeader: null,
      });
    });

    it('a mode switch keeps a dedupe header the user chose', async () => {
      const created = (
        await call('POST', '/api/v1/sources', {
          name: 'Own dedupe header',
          verificationMode: 'none',
          dedupeHeader: 'X-Event-Id',
        })
      ).json<Source>();
      const switched = await call('PATCH', `/api/v1/sources/${created.id}`, {
        verificationMode: 'standard-webhooks',
        secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
      });
      expect(switched.json<Source>().dedupeHeader).toBe('x-event-id');
    });

    it('rejects an empty update and unknown fields', async () => {
      const created = (
        await call('POST', '/api/v1/sources', { name: 'Empty update', verificationMode: 'none' })
      ).json<Source>();
      for (const payload of [{}, { slug: 'my-own-slug' }]) {
        const response = await call('PATCH', `/api/v1/sources/${created.id}`, payload);
        expect(response.statusCode).toBe(400);
      }
    });

    it('AC12.1 deletes a source with its connections and events', async () => {
      const created = (
        await call('POST', '/api/v1/sources', { name: 'To delete', verificationMode: 'none' })
      ).json<Source>();
      await tenant.createEvent({ id: created.id, slug: created.slug, secret: null });

      const response = await call('DELETE', `/api/v1/sources/${created.id}`);
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(await t.prisma.event.count({ where: { sourceId: created.id } })).toBe(0);
      expect((await call('GET', `/api/v1/sources/${created.id}`)).statusCode).toBe(404);
      expect((await call('DELETE', `/api/v1/sources/${created.id}`)).statusCode).toBe(404);
    });
  });

  describe('destinations', () => {
    it('AC12.1 creates a destination and returns its signing secret once', async () => {
      const response = await call('POST', '/api/v1/destinations', {
        name: 'Orders service',
        url: PUBLIC_URL,
      });

      expect(response.statusCode).toBe(201);
      const created = response.json<DestinationWithSecret>();
      expect(created).toEqual({
        id: expect.any(String) as string,
        name: 'Orders service',
        url: PUBLIC_URL,
        enabled: true,
        disabledReason: null,
        signingSecret: expect.stringMatching(/^whsec_[A-Za-z0-9+/]{43}=$/) as string,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });

      // SEC-ENC-06: the stored column is the encrypted envelope of exactly that secret.
      const row = await t.prisma.destination.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.signingSecretEnc).not.toContain(created.signingSecret.slice(6));
      expect(
        decryptSecret(row.signingSecretEnc, masterKey, {
          tenantId: tenant.id,
          purpose: 'destination-secret',
        }),
      ).toBe(created.signingSecret);

      // SEC-ENC-07: get and list never return it again.
      for (const url of [`/api/v1/destinations/${created.id}`, '/api/v1/destinations']) {
        const read = await call('GET', url);
        expect(read.statusCode).toBe(200);
        expect(read.body).not.toContain('signingSecret');
        expect(read.body).not.toContain(created.signingSecret.slice(6));
      }
    });

    it.each([
      ['the cloud metadata address', 'http://169.254.169.254/latest/meta-data'],
      ['loopback', 'http://127.0.0.1:4000/hook/x'],
      ['localhost (empty allowlist)', 'http://localhost:4000/hook/x'],
      ['a private range', 'http://10.0.0.5/'],
      ['a decimal-encoded loopback', 'http://2130706433/'],
      ['credentials in the URL', 'https://user:pass@93.184.216.34/'],
    ])(
      'AC9.1 SEC-SSRF-11 POST /api/v1/destinations with %s is 422 DESTINATION_URL_NOT_ALLOWED',
      async (_label, url) => {
        const before = await t.prisma.destination.count({ where: { tenantId: tenant.id } });
        const response = await call('POST', '/api/v1/destinations', { name: 'Blocked', url });

        expect(response.statusCode).toBe(422);
        expect(response.json<ErrorResponse>().error.code).toBe('DESTINATION_URL_NOT_ALLOWED');
        expect(await t.prisma.destination.count({ where: { tenantId: tenant.id } })).toBe(before);
      },
    );

    it('rejects a URL that is not http or https with 400 before any DNS lookup', async () => {
      const response = await call('POST', '/api/v1/destinations', {
        name: 'FTP',
        url: 'ftp://93.184.216.34/',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorResponse>().error.details?.[0]?.path).toBe('url');
    });

    it('AC12.1 updates a destination; a new URL is checked again; enabling clears disabledReason', async () => {
      const created = (
        await call('POST', '/api/v1/destinations', { name: 'Updatable', url: PUBLIC_URL })
      ).json<DestinationWithSecret>();
      const url = `/api/v1/destinations/${created.id}`;

      const blocked = await call('PATCH', url, { url: 'http://192.168.1.1/' });
      expect(blocked.statusCode).toBe(422);

      await t.prisma.destination.update({
        where: { id: created.id },
        data: { enabled: false, disabledReason: 'GONE_410' },
      });
      const enabled = await call('PATCH', url, { enabled: true, url: `${PUBLIC_URL}/v2` });
      expect(enabled.statusCode).toBe(200);
      expect(enabled.json<Destination>()).toMatchObject({
        enabled: true,
        disabledReason: null,
        url: `${PUBLIC_URL}/v2`,
      });
    });

    it('rotate-secret returns a new secret once and stores only that one', async () => {
      const created = (
        await call('POST', '/api/v1/destinations', { name: 'Rotating', url: PUBLIC_URL })
      ).json<DestinationWithSecret>();

      const response = await call('POST', `/api/v1/destinations/${created.id}/rotate-secret`);
      expect(response.statusCode).toBe(200);
      const rotated = response.json<DestinationWithSecret>();
      expect(rotated.signingSecret).toMatch(/^whsec_/);
      expect(rotated.signingSecret).not.toBe(created.signingSecret);

      const row = await t.prisma.destination.findUniqueOrThrow({ where: { id: created.id } });
      expect(
        decryptSecret(row.signingSecretEnc, masterKey, {
          tenantId: tenant.id,
          purpose: 'destination-secret',
        }),
      ).toBe(rotated.signingSecret);
    });

    it('AC12.1 deletes a destination with its connections and deliveries', async () => {
      const source = await tenant.addSource();
      const destination = await tenant.addDestination(source);
      const event = await tenant.createEvent(source);
      await tenant.createDelivery(event, destination);

      const response = await call('DELETE', `/api/v1/destinations/${destination.id}`);
      expect(response.statusCode).toBe(204);
      expect(await t.prisma.connection.count({ where: { id: destination.connectionId } })).toBe(0);
      expect(await t.prisma.delivery.count({ where: { destinationId: destination.id } })).toBe(0);
    });
  });

  describe('connections', () => {
    it('AC12.1 creates, reads, updates and deletes a connection with a filter', async () => {
      const source = await tenant.addSource();
      const destination = (
        await call('POST', '/api/v1/destinations', { name: 'Filtered', url: PUBLIC_URL })
      ).json<Destination>();
      const filter = { body: { type: 'order.created', 'data.amount': { $gte: 100 } } };

      const created = await call('POST', '/api/v1/connections', {
        name: 'Paid orders',
        sourceId: source.id,
        destinationId: destination.id,
        filter,
      });
      expect(created.statusCode).toBe(201);
      const connection = created.json<Connection>();
      expect(connection).toEqual({
        id: expect.any(String) as string,
        name: 'Paid orders',
        sourceId: source.id,
        destinationId: destination.id,
        enabled: true,
        filter,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      const url = `/api/v1/connections/${connection.id}`;
      expect((await call('GET', url)).json<Connection>()).toEqual(connection);

      // Changing another field keeps the filter; `filter: null` removes it.
      const renamed = await call('PATCH', url, { name: 'Renamed', enabled: false });
      expect(renamed.json<Connection>()).toMatchObject({ name: 'Renamed', enabled: false, filter });
      const cleared = await call('PATCH', url, { filter: null });
      expect(cleared.json<Connection>().filter).toBeNull();
      const row = await t.prisma.connection.findUniqueOrThrow({ where: { id: connection.id } });
      expect(row.filter).toBeNull(); // SQL NULL, not the JSON value null

      expect((await call('DELETE', url)).statusCode).toBe(204);
      expect((await call('GET', url)).statusCode).toBe(404);
    });

    it('AC6.2 rejects an invalid filter with 400 and the path of the problem', async () => {
      const source = await tenant.addSource();
      const destination = await tenant.addDestination(source);
      const other = await tenant.addSource();

      const response = await call('POST', '/api/v1/connections', {
        name: 'Bad filter',
        sourceId: other.id,
        destinationId: destination.id,
        filter: { body: { 'data.amount': { $regex: '.*' } } },
      });
      expect(response.statusCode).toBe(400);
      const { error } = response.json<ErrorResponse>();
      expect(error.code).toBe('VALIDATION_ERROR');
      expect(error.details?.[0]?.path).toMatch(/^filter\.body/);

      const update = await call('PATCH', `/api/v1/connections/${destination.connectionId}`, {
        filter: { $and: 'not-a-list' },
      });
      expect(update.statusCode).toBe(400);
    });

    it('a second connection for the same source and destination is 409 CONFLICT', async () => {
      const source = await tenant.addSource();
      const destination = await tenant.addDestination(source); // already connected
      const response = await call('POST', '/api/v1/connections', {
        name: 'Duplicate',
        sourceId: source.id,
        destinationId: destination.id,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json<ErrorResponse>().error).toMatchObject({
        code: 'CONFLICT',
        message: 'A connection for this source and destination already exists.',
      });
    });

    it('an unknown source or destination is 404', async () => {
      const source = await tenant.addSource();
      const response = await call('POST', '/api/v1/connections', {
        name: 'Nowhere',
        sourceId: source.id,
        destinationId: '019a7b20-0000-7000-8000-00000000dead',
      });
      expect(response.statusCode).toBe(404);
    });

    it('deleting a connection keeps its deliveries (connectionId becomes null)', async () => {
      const source = await tenant.addSource();
      const destination = await tenant.addDestination(source);
      const event = await tenant.createEvent(source);
      const delivery = await tenant.createDelivery(event, destination);

      expect(
        (await call('DELETE', `/api/v1/connections/${destination.connectionId}`)).statusCode,
      ).toBe(204);
      const row = await t.prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
      expect(row.connectionId).toBeNull();
    });

    it('filters the list by source and destination', async () => {
      const source = await tenant.addSource();
      const first = await tenant.addDestination(source);
      const second = await tenant.addDestination(source);

      const bySource = await call('GET', `/api/v1/connections?sourceId=${source.id}`);
      expect(
        bySource
          .json<Page<Connection>>()
          .data.map((c) => c.id)
          .sort(),
      ).toEqual([first.connectionId, second.connectionId].sort());
      const byDestination = await call('GET', `/api/v1/connections?destinationId=${second.id}`);
      expect(byDestination.json<Page<Connection>>().data.map((c) => c.id)).toEqual([
        second.connectionId,
      ]);
    });
  });

  describe('lists and limits', () => {
    it.each(['sources', 'destinations', 'connections'])(
      'AC12.1 GET /api/v1/%s pages newest first with limit and cursor, every row once',
      async (resource) => {
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const query: string = cursor === null ? '' : `&cursor=${cursor}`;
          const response = await call('GET', `/api/v1/${resource}?limit=2${query}`);
          expect(response.statusCode).toBe(200);
          const page = response.json<Page<{ id: string }>>();
          expect(page.data.length).toBeLessThanOrEqual(2);
          seen.push(...page.data.map((row) => row.id));
          cursor = page.pagination.nextCursor;
          expect(page.pagination.hasMore).toBe(cursor !== null);
        } while (cursor !== null);

        expect(seen.length).toBeGreaterThan(2); // more than one page was needed
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen).toEqual([...seen].sort().reverse()); // UUID v7: newest first
      },
    );

    it('AC12.3 a management body over 64 KiB is 413 PAYLOAD_TOO_LARGE', async () => {
      const response = await call('POST', '/api/v1/sources', {
        name: 'Big',
        verificationMode: 'none',
        padding: 'x'.repeat(70_000),
      });
      expect(response.statusCode).toBe(413);
      expect(response.json<ErrorResponse>().error).toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Body exceeds 65536 bytes.',
      });
    });

    it('AC12.3 a body that is not JSON is 400 VALIDATION_ERROR', async () => {
      const response = await t.app.inject({
        method: 'POST',
        url: '/api/v1/sources',
        headers: { ...key.headers, 'content-type': 'application/json' },
        payload: '{"name":',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorResponse>().error.code).toBe('VALIDATION_ERROR');
    });
  });
});
