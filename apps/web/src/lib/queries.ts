'use client';
// The dashboard's data hooks: one TanStack Query per API call, with the query keys the live
// stream invalidates (lib/stream.tsx). TanStack Query caches each response under its key,
// refetches it when it is invalidated, and shares it between every component that asks.
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { Connection, Destination, MetricsWindow, Page, Source } from '@hdl/shared';
import type { DeliveryFilters, EventFilters } from './api';
import { useApi } from './auth';

/** The next page's cursor, or undefined to say "no more pages". */
const nextCursor = (page: Page<unknown>) => page.pagination.nextCursor ?? undefined;

export function useEventsList(filters: EventFilters) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: ['events', filters],
    queryFn: ({ pageParam }) => api.listEvents(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: nextCursor,
  });
}

export function useEvent(eventId: string) {
  const api = useApi();
  return useQuery({ queryKey: ['event', eventId], queryFn: () => api.getEvent(eventId) });
}

export function useDelivery(deliveryId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['delivery', deliveryId],
    queryFn: () => api.getDelivery(deliveryId),
  });
}

export function useDeliveriesList(filters: DeliveryFilters) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: ['deliveries', filters],
    queryFn: ({ pageParam }) => api.listDeliveries(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: nextCursor,
  });
}

/**
 * Sources, destinations and connections are few, so the dashboard loads the first 100 of each
 * and uses them as lookup tables (a source's name next to an event, and so on).
 */
export function useSources() {
  const api = useApi();
  return useQuery({ queryKey: ['sources'], queryFn: () => api.listSources() });
}

export function useDestinations() {
  const api = useApi();
  return useQuery({ queryKey: ['destinations'], queryFn: () => api.listDestinations() });
}

export function useConnections() {
  const api = useApi();
  return useQuery({ queryKey: ['connections'], queryFn: () => api.listConnections() });
}

/** id -> name, for showing names instead of UUIDs. */
export function useNames(): {
  source(id: string): string;
  destination(id: string): string;
} {
  const sources = useSources().data?.data ?? [];
  const destinations = useDestinations().data?.data ?? [];
  const byId = <T extends Source | Destination | Connection>(rows: T[]) =>
    new Map(rows.map((row) => [row.id, row.name]));
  const sourceNames = byId(sources);
  const destinationNames = byId(destinations);
  return {
    source: (id) => sourceNames.get(id) ?? id.slice(0, 8),
    destination: (id) => destinationNames.get(id) ?? id.slice(0, 8),
  };
}

export function useMetrics(window: MetricsWindow) {
  const api = useApi();
  // The stream invalidates ['metrics'] on every delivery; the interval keeps "now" moving.
  const summary = useQuery({
    queryKey: ['metrics', 'summary', window],
    queryFn: () => api.metricsSummary(window),
    refetchInterval: 30_000,
  });
  const timeseries = useQuery({
    queryKey: ['metrics', 'timeseries', window],
    queryFn: () => api.metricsTimeseries(window),
    refetchInterval: 30_000,
  });
  return { summary, timeseries };
}
