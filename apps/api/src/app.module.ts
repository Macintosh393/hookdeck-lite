// The root NestJS module: wires the shared connections, the error filter and the controllers
// together: ingestion, the probes, the management API (/api/v1) behind the ApiKeyGuard, and the
// live stream. Contract for every route: docs/api/openapi.yaml
import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import type { Env, Logger } from '@hdl/core';
import { ApiKeyGuard } from './auth/api-key.guard.js';
import { WhoamiController } from './auth/whoami.controller.js';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { ConnectionsController } from './connections/connections.controller.js';
import { ConnectionsService } from './connections/connections.service.js';
import { DeliveriesController } from './deliveries/deliveries.controller.js';
import { DeliveriesService } from './deliveries/deliveries.service.js';
import { ReplayService } from './deliveries/replay.service.js';
import { DestinationsController } from './destinations/destinations.controller.js';
import { DestinationsService } from './destinations/destinations.service.js';
import { EventsController } from './events/events.controller.js';
import { EventsService } from './events/events.service.js';
import { HealthController } from './health/health.controller.js';
import { IngestController } from './ingest/ingest.controller.js';
import { IngestService } from './ingest/ingest.service.js';
import { SourceCache } from './ingest/source-cache.js';
import { InfrastructureModule } from './infrastructure/infrastructure.module.js';
import { MetricsController } from './metrics/metrics.controller.js';
import { MetricsService } from './metrics/metrics.service.js';
import { SourcesController } from './sources/sources.controller.js';
import { SourcesService } from './sources/sources.service.js';
import { StreamHub, STREAM_KEEPALIVE_MS } from './stream/stream-hub.js';
import { StreamController } from './stream/stream.controller.js';

export interface AppModuleOptions {
  redisReadyTimeoutMs: number;
  /** Period of the SSE keep-alive comment. */
  streamKeepAliveMs: number;
}

@Module({})
export class AppModule {
  static forRoot(env: Env, logger: Logger, options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [InfrastructureModule.forRoot(env, logger, options)],
      controllers: [
        HealthController,
        IngestController,
        WhoamiController,
        SourcesController,
        DestinationsController,
        ConnectionsController,
        EventsController,
        DeliveriesController,
        MetricsController,
        StreamController,
      ],
      providers: [
        SourceCache,
        IngestService,
        ApiKeyGuard,
        SourcesService,
        DestinationsService,
        ConnectionsService,
        EventsService,
        DeliveriesService,
        ReplayService,
        MetricsService,
        { provide: STREAM_KEEPALIVE_MS, useValue: options.streamKeepAliveMs },
        StreamHub,
        // APP_FILTER registers the filter globally and lets it use dependency injection.
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    };
  }
}
