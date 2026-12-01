// CRUD for sources: the inbound endpoints webhooks are sent to (POST /in/{slug}). A source's
// secret is encrypted before it is stored and is never returned, except once when the server
// generated it. Every query carries the caller's tenantId (AC12.2).
// Contract: docs/api/openapi.yaml (tag Sources). Verification modes: docs/SECURITY.md#modes
import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { decodeWhsecSecret, encryptSecret, generateWhsecSecret } from '@hdl/core';
import { isUniqueViolation } from '@hdl/database';
import type { PrismaClient, Source as SourceRow } from '@hdl/database';
import type {
  ListQuery,
  Page,
  Source,
  SourceCreated,
  SourceCreateInput,
  SourceUpdateInput,
  VerificationConfig,
  VerificationMode,
} from '@hdl/shared';
import { ApiError } from '../common/api-error.js';
import { decodeCursor, toPage } from '../common/pagination.js';
import { storedVerificationConfig, toSource } from '../common/serializers.js';
import { notFound } from '../common/validation.js';
import { SourceCache } from '../ingest/source-cache.js';
import { MASTER_KEY, PRISMA } from '../tokens.js';

/** Slugs appear in URLs: lowercase letters, digits and dashes (openapi.yaml, SourceSlug). */
const SLUG_BASE_MAX = 60;
const SLUG_SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** Attempts at a unique slug. Six random characters give 2 billion suffixes per name. */
const SLUG_ATTEMPTS = 3;

/** "Stripe (test)" -> "stripe-test-k3f9a2". The random suffix makes slugs hard to guess. */
export function makeSlug(name: string, random: (bytes: number) => Buffer = randomBytes): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, SLUG_BASE_MAX)
      .replace(/-+$/, '') || 'source';
  const suffix = Array.from(
    random(6),
    (byte) => SLUG_SUFFIX_ALPHABET[byte % SLUG_SUFFIX_ALPHABET.length],
  ).join('');
  return `${base}-${suffix}`;
}

const invalid = (path: string, message: string): ApiError =>
  new ApiError(400, 'VALIDATION_ERROR', 'Request validation failed.', {}, [{ path, message }]);

/**
 * A standard-webhooks secret is the base64 key with a `whsec_` prefix. Checked here so a typo is
 * a 400 now, not a 500 on every webhook later (the verifier cannot use a malformed secret).
 */
function assertWhsecSecret(secret: string): void {
  try {
    decodeWhsecSecret(secret);
  } catch {
    throw invalid('secret', 'must be a whsec_ secret (whsec_ followed by base64)');
  }
}

@Injectable()
export class SourcesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(MASTER_KEY) private readonly masterKey: Buffer,
    private readonly sourceCache: SourceCache,
  ) {}

  async list(tenantId: string, query: ListQuery): Promise<Page<Source>> {
    const beforeId = decodeCursor(query.cursor);
    const rows = await this.prisma.source.findMany({
      where: { tenantId, ...(beforeId ? { id: { lt: beforeId } } : {}) },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    return toPage(rows, query.limit, toSource);
  }

  async get(tenantId: string, sourceId: string): Promise<Source> {
    return toSource(await this.findOwned(tenantId, sourceId));
  }

  async create(tenantId: string, input: SourceCreateInput): Promise<SourceCreated> {
    const mode = input.verificationMode;
    // The Zod schema has already checked that config and secret fit the mode.
    const config: VerificationConfig = input.verificationConfig ?? defaultConfig(mode);
    let secret: string | null = null;
    let generated = false;
    if (mode === 'standard-webhooks') {
      if (input.secret === undefined) {
        secret = generateWhsecSecret();
        generated = true;
      } else {
        assertWhsecSecret(input.secret);
        secret = input.secret;
      }
    } else if (mode === 'generic-hmac') {
      secret = input.secret ?? null;
    }

    const data = {
      tenantId,
      name: input.name,
      verificationMode: mode,
      verificationConfig: config,
      secretEnc: secret === null ? null : this.encrypt(tenantId, secret),
      dedupeHeader:
        input.dedupeHeader !== undefined ? input.dedupeHeader : defaultDedupeHeader(mode),
    };

    // A slug collision is astronomically unlikely, but the unique index decides, not a SELECT.
    for (let attempt = 1; ; attempt++) {
      try {
        const row = await this.prisma.source.create({
          data: { ...data, slug: makeSlug(input.name) },
        });
        const source = toSource(row);
        // A generated secret is useless unless the caller can read it: this is the only time.
        return generated && secret !== null ? { ...source, secret } : source;
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= SLUG_ATTEMPTS) throw error;
      }
    }
  }

  async update(tenantId: string, sourceId: string, input: SourceUpdateInput): Promise<Source> {
    const row = await this.findOwned(tenantId, sourceId);
    const mode: VerificationMode =
      input.verificationMode ?? (row.verificationMode as VerificationMode);
    const modeChanged = mode !== row.verificationMode;

    // The settings that apply after the update: sent ones win, otherwise the stored ones if the
    // mode stays the same. generic-hmac has required settings, so a switch to it must send them.
    const config: VerificationConfig | undefined =
      input.verificationConfig ??
      (modeChanged
        ? mode === 'generic-hmac'
          ? undefined
          : defaultConfig(mode)
        : storedVerificationConfig(row));
    if (config === undefined) {
      throw invalid('verificationConfig', 'verificationConfig is required for generic-hmac');
    }
    if (config.mode !== mode) {
      throw invalid(
        'verificationConfig.mode',
        'verificationConfig.mode must equal verificationMode',
      );
    }

    let secretEnc: string | null | undefined; // undefined = leave the stored one
    if (mode === 'none') {
      if (input.secret !== undefined) {
        throw invalid('secret', 'secret is not allowed when verificationMode is none');
      }
      secretEnc = null;
    } else if (input.secret !== undefined) {
      if (mode === 'standard-webhooks') assertWhsecSecret(input.secret);
      secretEnc = this.encrypt(tenantId, input.secret);
    } else if (row.secretEnc === null || (modeChanged && mode === 'generic-hmac')) {
      // No usable secret: a source switched from `none`, or a whsec_ secret that a
      // generic-hmac provider would not know.
      throw invalid('secret', `secret is required for ${mode}`);
    } else if (modeChanged && mode === 'standard-webhooks') {
      // The stored secret was a generic-hmac secret; it may not be a whsec_ secret.
      throw invalid('secret', 'secret is required when switching to standard-webhooks');
    }

    // A sent value wins. Otherwise a mode switch carries a default header over to the new mode's
    // default (so a switch to standard-webhooks deduplicates on webhook-id, as a new source
    // would), and leaves a header the user chose alone. undefined = leave the stored one.
    const dedupeHeader: string | null | undefined =
      input.dedupeHeader !== undefined
        ? input.dedupeHeader
        : modeChanged &&
            row.dedupeHeader === defaultDedupeHeader(row.verificationMode as VerificationMode)
          ? defaultDedupeHeader(mode)
          : undefined;

    const updated = await this.prisma.source.update({
      where: { id: row.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(dedupeHeader !== undefined ? { dedupeHeader } : {}),
        verificationMode: mode,
        verificationConfig: config,
        ...(secretEnc !== undefined ? { secretEnc } : {}),
      },
    });
    this.sourceCache.invalidate(row.slug);
    return toSource(updated);
  }

  /** Cascades to the source's connections, events, deliveries and attempts (DATA-MODEL.md). */
  async remove(tenantId: string, sourceId: string): Promise<void> {
    const row = await this.findOwned(tenantId, sourceId);
    await this.prisma.source.delete({ where: { id: row.id } });
    this.sourceCache.invalidate(row.slug);
  }

  /** Another tenant's source is "not found", exactly like one that does not exist. */
  private async findOwned(tenantId: string, sourceId: string): Promise<SourceRow> {
    const row = await this.prisma.source.findFirst({ where: { id: sourceId, tenantId } });
    if (row === null) throw notFound();
    return row;
  }

  private encrypt(tenantId: string, secret: string): string {
    return encryptSecret(secret, this.masterKey, { tenantId, purpose: 'source-secret' });
  }
}

/** The provider's event-id header a mode deduplicates on by default (docs/SECURITY.md#deduplication). */
function defaultDedupeHeader(mode: VerificationMode): string | null {
  return mode === 'standard-webhooks' ? 'webhook-id' : null;
}

/** The settings of the modes that have none of their own. */
function defaultConfig(mode: VerificationMode): VerificationConfig {
  if (mode === 'generic-hmac') {
    // Unreachable: the create schema requires verificationConfig for generic-hmac.
    throw invalid('verificationConfig', 'verificationConfig is required for generic-hmac');
  }
  return { mode };
}
