// GET /api/v1/metrics/summary and /timeseries. HTTP only: validation in, JSON out.
// Contract: docs/api/openapi.yaml (tag Metrics).
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { metricsQuerySchema } from '@hdl/shared';
import type { MetricsSummary, MetricsTimeseries } from '@hdl/shared';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentAuth } from '../auth/auth-context.js';
import type { AuthContext } from '../auth/auth-context.js';
import { parseOrThrow } from '../common/validation.js';
import { MetricsService } from './metrics.service.js';

@Controller('api/v1/metrics')
@UseGuards(ApiKeyGuard)
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get('summary')
  summary(@CurrentAuth() auth: AuthContext, @Query() query: unknown): Promise<MetricsSummary> {
    const { window } = parseOrThrow(metricsQuerySchema, query);
    return this.metrics.summary(auth.tenant.id, window);
  }

  @Get('timeseries')
  timeseries(
    @CurrentAuth() auth: AuthContext,
    @Query() query: unknown,
  ): Promise<MetricsTimeseries> {
    const { window } = parseOrThrow(metricsQuerySchema, query);
    return this.metrics.timeseries(auth.tenant.id, window);
  }
}
