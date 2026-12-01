// /api/v1/destinations: list, create, get, update, delete, rotate-secret. HTTP only: validation
// in, JSON out. replay-dead lives in deliveries.controller.ts, because it creates deliveries.
// Contract: docs/api/openapi.yaml (tag Destinations).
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
import { destinationCreateSchema, destinationUpdateSchema, listQuerySchema } from '@hdl/shared';
import type { Destination, DestinationWithSecret, Page } from '@hdl/shared';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentAuth } from '../auth/auth-context.js';
import type { AuthContext } from '../auth/auth-context.js';
import { parseOrThrow, requireUuid } from '../common/validation.js';
import { DestinationsService } from './destinations.service.js';

@Controller('api/v1/destinations')
@UseGuards(ApiKeyGuard)
export class DestinationsController {
  constructor(private readonly destinations: DestinationsService) {}

  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: unknown): Promise<Page<Destination>> {
    return this.destinations.list(auth.tenant.id, parseOrThrow(listQuerySchema, query));
  }

  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: unknown): Promise<DestinationWithSecret> {
    return this.destinations.create(auth.tenant.id, parseOrThrow(destinationCreateSchema, body));
  }

  @Get(':destinationId')
  get(
    @CurrentAuth() auth: AuthContext,
    @Param('destinationId') destinationId: string,
  ): Promise<Destination> {
    return this.destinations.get(auth.tenant.id, requireUuid(destinationId));
  }

  @Patch(':destinationId')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('destinationId') destinationId: string,
    @Body() body: unknown,
  ): Promise<Destination> {
    const id = requireUuid(destinationId);
    return this.destinations.update(
      auth.tenant.id,
      id,
      parseOrThrow(destinationUpdateSchema, body),
    );
  }

  @Delete(':destinationId')
  @HttpCode(204)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('destinationId') destinationId: string,
  ): Promise<void> {
    await this.destinations.remove(auth.tenant.id, requireUuid(destinationId));
  }

  // 200, not 201: nothing new is created; the destination gets a new secret.
  @Post(':destinationId/rotate-secret')
  @HttpCode(200)
  rotateSecret(
    @CurrentAuth() auth: AuthContext,
    @Param('destinationId') destinationId: string,
  ): Promise<DestinationWithSecret> {
    return this.destinations.rotateSecret(auth.tenant.id, requireUuid(destinationId));
  }
}
