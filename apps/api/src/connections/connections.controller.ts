// /api/v1/connections: list, create, get, update, delete. HTTP only: validation in, JSON out.
// Contract: docs/api/openapi.yaml (tag Connections).
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  connectionCreateSchema,
  connectionListQuerySchema,
  connectionUpdateSchema,
} from '@hdl/shared';
import type { Connection, Page } from '@hdl/shared';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentAuth } from '../auth/auth-context.js';
import type { AuthContext } from '../auth/auth-context.js';
import { parseOrThrow, requireUuid } from '../common/validation.js';
import { ConnectionsService } from './connections.service.js';

@Controller('api/v1/connections')
@UseGuards(ApiKeyGuard)
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: unknown): Promise<Page<Connection>> {
    return this.connections.list(auth.tenant.id, parseOrThrow(connectionListQuerySchema, query));
  }

  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: unknown): Promise<Connection> {
    return this.connections.create(auth.tenant.id, parseOrThrow(connectionCreateSchema, body));
  }

  @Get(':connectionId')
  get(
    @CurrentAuth() auth: AuthContext,
    @Param('connectionId') connectionId: string,
  ): Promise<Connection> {
    return this.connections.get(auth.tenant.id, requireUuid(connectionId));
  }

  @Patch(':connectionId')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('connectionId') connectionId: string,
    @Body() body: unknown,
  ): Promise<Connection> {
    const id = requireUuid(connectionId);
    return this.connections.update(auth.tenant.id, id, parseOrThrow(connectionUpdateSchema, body));
  }

  @Delete(':connectionId')
  @HttpCode(204)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('connectionId') connectionId: string,
  ): Promise<void> {
    await this.connections.remove(auth.tenant.id, requireUuid(connectionId));
  }
}
