// Request size limits of the management API. Ingestion uses INGEST_MAX_BODY_BYTES instead.
// Spec: docs/SECURITY.md#input-limits

/** Every route under this prefix is the management API and needs an API key. */
export const MANAGEMENT_PREFIX = '/api/v1';

/** Largest management request body. Names, URLs and filters (4 KiB at most) fit easily. */
export const MANAGEMENT_MAX_BODY_BYTES = 65_536;

/** The body limit that applied to a request, for the 413 message. */
export function bodyLimitFor(url: string, ingestMaxBodyBytes: number): number {
  return url.startsWith(MANAGEMENT_PREFIX) ? MANAGEMENT_MAX_BODY_BYTES : ingestMaxBodyBytes;
}
