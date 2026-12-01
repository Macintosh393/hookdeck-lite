// CRUD for destinations: the subscriber URLs deliveries are sent to. A URL is checked against
// the SSRF rules when it is set (422 DESTINATION_URL_NOT_ALLOWED); the check that protects us
// runs again on every attempt in the worker. The signing secret is generated here, encrypted,
// and returned once: on create and on rotate. Every query carries the caller's tenantId (AC12.2).
// Contract: docs/api/openapi.yaml (tag Destinations). Rules: docs/SECURITY.md#ssrf-protection
import { Inject, Injectable } from '@nestjs/common';
import { encryptSecret, generateWhsecSecret, validateDestinationUrl } from '@hdl/core';
import type { Env } from '@hdl/core';
import type { Destination as DestinationRow, PrismaClient } from '@hdl/database';
import type {
  Destination,
  DestinationCreateInput,
  DestinationUpdateInput,
  DestinationWithSecret,
  ListQuery,
  Page,
} from '@hdl/shared';
import { ApiError } from '../common/api-error.js';
import { decodeCursor, toPage } from '../common/pagination.js';
import { toDestination } from '../common/serializers.js';
import { notFound } from '../common/validation.js';
import { ENV, MASTER_KEY, PRISMA } from '../tokens.js';

@Injectable()
export class DestinationsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(MASTER_KEY) private readonly masterKey: Buffer,
  ) {}

  async list(tenantId: string, query: ListQuery): Promise<Page<Destination>> {
    const beforeId = decodeCursor(query.cursor);
    const rows = await this.prisma.destination.findMany({
      where: { tenantId, ...(beforeId ? { id: { lt: beforeId } } : {}) },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    return toPage(rows, query.limit, toDestination);
  }

  async get(tenantId: string, destinationId: string): Promise<Destination> {
    return toDestination(await this.findOwned(tenantId, destinationId));
  }

  async create(tenantId: string, input: DestinationCreateInput): Promise<DestinationWithSecret> {
    await this.assertUrlAllowed(input.url);
    const signingSecret = generateWhsecSecret();
    const row = await this.prisma.destination.create({
      data: {
        tenantId,
        name: input.name,
        url: input.url,
        signingSecretEnc: this.encrypt(tenantId, signingSecret),
      },
    });
    return { ...toDestination(row), signingSecret };
  }

  async update(
    tenantId: string,
    destinationId: string,
    input: DestinationUpdateInput,
  ): Promise<Destination> {
    const row = await this.findOwned(tenantId, destinationId);
    if (input.url !== undefined && input.url !== row.url) await this.assertUrlAllowed(input.url);

    const updated = await this.prisma.destination.update({
      where: { id: row.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        // Re-enabling is the user's answer to whatever disabled it (e.g. GONE_410).
        ...(input.enabled === true ? { disabledReason: null } : {}),
      },
    });
    return toDestination(updated);
  }

  /** The old secret stops being used at once: the worker decrypts the current one per attempt. */
  async rotateSecret(tenantId: string, destinationId: string): Promise<DestinationWithSecret> {
    const row = await this.findOwned(tenantId, destinationId);
    const signingSecret = generateWhsecSecret();
    const updated = await this.prisma.destination.update({
      where: { id: row.id },
      data: { signingSecretEnc: this.encrypt(tenantId, signingSecret) },
    });
    return { ...toDestination(updated), signingSecret };
  }

  /** Cascades to the destination's connections, deliveries and attempts (DATA-MODEL.md). */
  async remove(tenantId: string, destinationId: string): Promise<void> {
    const row = await this.findOwned(tenantId, destinationId);
    await this.prisma.destination.delete({ where: { id: row.id } });
  }

  /** Another tenant's destination is "not found", exactly like one that does not exist. */
  private async findOwned(tenantId: string, destinationId: string): Promise<DestinationRow> {
    const row = await this.prisma.destination.findFirst({ where: { id: destinationId, tenantId } });
    if (row === null) throw notFound();
    return row;
  }

  /**
   * Scheme, credentials, DNS and blocked ranges (rules 1–4 and 9 of SECURITY.md). A courtesy to
   * the user that rejects obvious mistakes early; DNS can change later, so the worker checks again.
   */
  private async assertUrlAllowed(url: string): Promise<void> {
    const check = await validateDestinationUrl(url, { allowlist: this.env.SSRF_ALLOWLIST });
    if (!check.ok) throw new ApiError(422, 'DESTINATION_URL_NOT_ALLOWED', check.reason);
  }

  private encrypt(tenantId: string, secret: string): string {
    return encryptSecret(secret, this.masterKey, { tenantId, purpose: 'destination-secret' });
  }
}
