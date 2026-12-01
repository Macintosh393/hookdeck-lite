// CRUD for connections: "events of this source go to this destination, if they pass this
// filter". Fan-out reads them (docs/QUEUES.md#fan-out-processor). The filter was validated by
// the Zod schema with the filter engine's own parser (docs/FILTER-RULES.md). Every query carries
// the caller's tenantId (AC12.2). Contract: docs/api/openapi.yaml (tag Connections).
import { Inject, Injectable } from '@nestjs/common';
import { isUniqueViolation, Prisma } from '@hdl/database';
import type { Connection as ConnectionRow, PrismaClient } from '@hdl/database';
import type {
  Connection,
  ConnectionCreateInput,
  ConnectionListQuery,
  ConnectionUpdateInput,
  Page,
} from '@hdl/shared';
import { ApiError } from '../common/api-error.js';
import { decodeCursor, toPage } from '../common/pagination.js';
import { toConnection } from '../common/serializers.js';
import { notFound } from '../common/validation.js';
import { PRISMA } from '../tokens.js';

/**
 * The value to store in the nullable jsonb `filter` column. Prisma needs `DbNull` for SQL NULL,
 * because a plain `null` would be ambiguous with the JSON value `null`.
 */
function filterValue(filter: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return filter === null || filter === undefined ? Prisma.DbNull : filter;
}

@Injectable()
export class ConnectionsService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async list(tenantId: string, query: ConnectionListQuery): Promise<Page<Connection>> {
    const beforeId = decodeCursor(query.cursor);
    const rows = await this.prisma.connection.findMany({
      where: {
        tenantId,
        ...(query.sourceId ? { sourceId: query.sourceId } : {}),
        ...(query.destinationId ? { destinationId: query.destinationId } : {}),
        ...(beforeId ? { id: { lt: beforeId } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    return toPage(rows, query.limit, toConnection);
  }

  async get(tenantId: string, connectionId: string): Promise<Connection> {
    return toConnection(await this.findOwned(tenantId, connectionId));
  }

  async create(tenantId: string, input: ConnectionCreateInput): Promise<Connection> {
    // Both ends must belong to the caller. Without this check a tenant could route its events
    // to another tenant's destination by guessing an id.
    const [source, destination] = await Promise.all([
      this.prisma.source.findFirst({
        where: { id: input.sourceId, tenantId },
        select: { id: true },
      }),
      this.prisma.destination.findFirst({
        where: { id: input.destinationId, tenantId },
        select: { id: true },
      }),
    ]);
    if (source === null || destination === null) throw notFound();

    try {
      const row = await this.prisma.connection.create({
        data: {
          tenantId,
          name: input.name,
          sourceId: input.sourceId,
          destinationId: input.destinationId,
          enabled: input.enabled,
          filter: filterValue(input.filter),
        },
      });
      return toConnection(row);
    } catch (error) {
      // The unique index on (sourceId, destinationId) decides, so two concurrent creates
      // cannot both succeed.
      if (isUniqueViolation(error)) {
        throw new ApiError(
          409,
          'CONFLICT',
          'A connection for this source and destination already exists.',
        );
      }
      throw error;
    }
  }

  async update(
    tenantId: string,
    connectionId: string,
    input: ConnectionUpdateInput,
  ): Promise<Connection> {
    const row = await this.findOwned(tenantId, connectionId);
    const updated = await this.prisma.connection.update({
      where: { id: row.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        // `filter: null` removes the filter; leaving the key out keeps it.
        ...('filter' in input ? { filter: filterValue(input.filter) } : {}),
      },
    });
    return toConnection(updated);
  }

  /** Deliveries are kept; their connectionId becomes NULL (ON DELETE SET NULL). */
  async remove(tenantId: string, connectionId: string): Promise<void> {
    const row = await this.findOwned(tenantId, connectionId);
    await this.prisma.connection.delete({ where: { id: row.id } });
  }

  /** Another tenant's connection is "not found", exactly like one that does not exist. */
  private async findOwned(tenantId: string, connectionId: string): Promise<ConnectionRow> {
    const row = await this.prisma.connection.findFirst({ where: { id: connectionId, tenantId } });
    if (row === null) throw notFound();
    return row;
  }
}
