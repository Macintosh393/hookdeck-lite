'use client';
// Client-side context for every page: the query cache, the API key, and the page frame.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Shell } from '@/components/shell';
import { AuthProvider } from '@/lib/auth';

export function Providers({ children }: { children: ReactNode }) {
  // One cache per browser tab. useState keeps it across re-renders.
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // The live stream tells us when data changes, so cached data stays fresh until then.
            staleTime: 30_000,
            retry: 1,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Shell>{children}</Shell>
      </AuthProvider>
    </QueryClientProvider>
  );
}
