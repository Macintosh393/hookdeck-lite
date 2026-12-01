// /api/v1/sources: list, create, get, update, delete. HTTP only: validation in, JSON out.
// Contract: docs/api/openapi.yaml (tag Sources).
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
import { listQuerySchema, sourceCreateSchema, sourceUpdateSchema } from '@hdl/shared';
import type { Page, Source, SourceCreated } from '@hdl/shared';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentAuth } from '../auth/auth-context.js';
import type { AuthContext } from '../auth/auth-context.js';
import { parseOrThrow, requireUuid } from '../common/validation.js';
import { SourcesService } from './sources.service.js';

@Controller('api/v1/sources')
@UseGuards(ApiKeyGuard)
export class SourcesController {
  constructor(private readonly sources: SourcesService) {}

  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: unknown): Promise<Page<Source>> {
    return this.sources.list(auth.tenant.id, parseOrThrow(listQuerySchema, query));
  }

  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: unknown): Promise<SourceCreated> {
    return this.sources.create(auth.tenant.id, parseOrThrow(sourceCreateSchema, body));
  }

  @Get(':sourceId')
  get(@CurrentAuth() auth: AuthContext, @Param('sourceId') sourceId: string): Promise<Source> {
    return this.sources.get(auth.tenant.id, requireUuid(sourceId));
  }

  @Patch(':sourceId')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('sourceId') sourceId: string,
    @Body() body: unknown,
  ): Promise<Source> {
    const id = requireUuid(sourceId);
    return this.sources.update(auth.tenant.id, id, parseOrThrow(sourceUpdateSchema, body));
  }

  @Delete(':sourceId')
  @HttpCode(204)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('sourceId') sourceId: string,
  ): Promise<void> {
    await this.sources.remove(auth.tenant.id, requireUuid(sourceId));
  }
}
