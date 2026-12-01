// GET /api/v1/stream: the live stream as Server-Sent Events. The guard runs first, like on every
// /api/v1 route, so a request without a valid key gets a 401 and opens nothing (SEC-AUTH-04).
// Contract: docs/api/openapi.yaml (operation stream). Decision: docs/adr/0011-live-stream.md
import { Controller, Sse, SseSignal, UseGuards } from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentAuth } from '../auth/auth-context.js';
import type { AuthContext } from '../auth/auth-context.js';
import { StreamHub } from './stream-hub.js';

@Controller('api/v1/stream')
@UseGuards(ApiKeyGuard)
export class StreamController {
  constructor(private readonly hub: StreamHub) {}

  // @Sse() makes NestJS write `text/event-stream`: one `event:` and `data:` block per value the
  // Observable emits, until the client disconnects or the Observable completes. The tenant id
  // comes from the API key, never from the request, so a client can only hear its own tenant.
  @Sse()
  stream(
    @CurrentAuth() auth: AuthContext,
    @SseSignal() signal: AbortSignal,
  ): Promise<Observable<MessageEvent>> {
    return this.hub.open(auth.tenant.id, signal);
  }
}
