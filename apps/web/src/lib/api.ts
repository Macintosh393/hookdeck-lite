// The dashboard's typed client for the management API. Every request carries the API key as a
// Bearer token; every response type comes from @hdl/shared, the same types the api produces, so
// a contract change breaks the build here instead of the page at runtime.
// Contract: docs/api/openapi.yaml
import type {
  BulkReplayResponse,
  Connection,
  ConnectionCreateInput,
  ConnectionUpdateInput,
  Delivery,
  DeliveryDetail,
  DeliveryStatus,
  Destination,
  DestinationCreateInput,
  DestinationUpdateInput,
  DestinationWithSecret,
  ErrorResponse,
  Event,
  EventDetail,
  EventStatus,
  MetricsSummary,
  MetricsTimeseries,
  MetricsWindow,
  Page,
  Source,
  SourceCreated,
  SourceCreateInput,
  SourceUpdateInput,
  Whoami,
} from '@hdl/shared';

/** Where the api runs. Inlined by Next.js at build time from NEXT_PUBLIC_API_URL. */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(
  /\/+$/,
  '',
);

/** A failed request, in the api's one error shape. `status` 0 means the api was not reachable. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Array<{ path: string; message: string }> = [],
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function request<T>(
  apiKey: string,
  method: Method,
  path: string,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        // Only when there is a body: the api's JSON parser answers 400 to an empty JSON body.
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new ApiRequestError(0, 'NETWORK_ERROR', `Could not reach the api at ${API_URL}.`);
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let json: unknown;
  try {
    json = text === '' ? undefined : JSON.parse(text);
  } catch {
    // Not the api's JSON: a proxy's error page, for example. For an error the status still says
    // what happened; a success we cannot read is an error of its own.
    if (response.ok) {
      throw new ApiRequestError(
        response.status,
        'INVALID_RESPONSE',
        'The api answered with non-JSON.',
      );
    }
  }
  if (!response.ok) {
    const error = (json as Partial<ErrorResponse> | undefined)?.error;
    throw new ApiRequestError(
      response.status,
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? `Request failed with status ${response.status}.`,
      error?.details,
    );
  }
  return json as T;
}

/** Builds `?a=1&b=2` from the defined values only. */
function query(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(name, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

export interface EventFilters {
  sourceId?: string;
  status?: EventStatus;
}

export interface DeliveryFilters {
  status?: DeliveryStatus;
  destinationId?: string;
  eventId?: string;
}

/** All endpoints, bound to one API key. */
export function createApiClient(apiKey: string) {
  const get = <T>(path: string) => request<T>(apiKey, 'GET', path);
  const send = <T>(method: Method, path: string, body?: unknown) =>
    request<T>(apiKey, method, path, body);

  return {
    whoami: () => get<Whoami>('/api/v1/whoami'),

    listEvents: (filters: EventFilters, cursor?: string, limit = 50) =>
      get<Page<Event>>(`/api/v1/events${query({ ...filters, cursor, limit })}`),
    getEvent: (eventId: string) => get<EventDetail>(`/api/v1/events/${eventId}`),

    listDeliveries: (filters: DeliveryFilters, cursor?: string, limit = 50) =>
      get<Page<Delivery>>(`/api/v1/deliveries${query({ ...filters, cursor, limit })}`),
    getDelivery: (deliveryId: string) => get<DeliveryDetail>(`/api/v1/deliveries/${deliveryId}`),
    replayDelivery: (deliveryId: string) =>
      send<Delivery>('POST', `/api/v1/deliveries/${deliveryId}/replay`),
    replayDead: (destinationId: string) =>
      send<BulkReplayResponse>('POST', `/api/v1/destinations/${destinationId}/replay-dead`),

    listSources: (cursor?: string, limit = 100) =>
      get<Page<Source>>(`/api/v1/sources${query({ cursor, limit })}`),
    createSource: (input: SourceCreateInput) =>
      send<SourceCreated>('POST', '/api/v1/sources', input),
    updateSource: (sourceId: string, input: SourceUpdateInput) =>
      send<Source>('PATCH', `/api/v1/sources/${sourceId}`, input),
    deleteSource: (sourceId: string) => send<void>('DELETE', `/api/v1/sources/${sourceId}`),

    listDestinations: (cursor?: string, limit = 100) =>
      get<Page<Destination>>(`/api/v1/destinations${query({ cursor, limit })}`),
    createDestination: (input: DestinationCreateInput) =>
      send<DestinationWithSecret>('POST', '/api/v1/destinations', input),
    updateDestination: (destinationId: string, input: DestinationUpdateInput) =>
      send<Destination>('PATCH', `/api/v1/destinations/${destinationId}`, input),
    rotateDestinationSecret: (destinationId: string) =>
      send<DestinationWithSecret>('POST', `/api/v1/destinations/${destinationId}/rotate-secret`),
    deleteDestination: (destinationId: string) =>
      send<void>('DELETE', `/api/v1/destinations/${destinationId}`),

    listConnections: (cursor?: string, limit = 100) =>
      get<Page<Connection>>(`/api/v1/connections${query({ cursor, limit })}`),
    createConnection: (input: Omit<ConnectionCreateInput, 'enabled'> & { enabled?: boolean }) =>
      send<Connection>('POST', '/api/v1/connections', input),
    updateConnection: (connectionId: string, input: ConnectionUpdateInput) =>
      send<Connection>('PATCH', `/api/v1/connections/${connectionId}`, input),
    deleteConnection: (connectionId: string) =>
      send<void>('DELETE', `/api/v1/connections/${connectionId}`),

    metricsSummary: (window: MetricsWindow) =>
      get<MetricsSummary>(`/api/v1/metrics/summary${query({ window })}`),
    metricsTimeseries: (window: MetricsWindow) =>
      get<MetricsTimeseries>(`/api/v1/metrics/timeseries${query({ window })}`),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
