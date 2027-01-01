import { QueryCache, QueryClient } from '@tanstack/react-query';
import { logUsage } from './usage.ts';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    // By default React Query pauses everything while the browser says it is offline, which
    // leaves a page loading forever and a button doing nothing. Failing lets the app say why.
    defaultOptions: {
      queries: { networkMode: 'always', refetchOnReconnect: true },
      mutations: { networkMode: 'always' },
    },
    // A failed load is what the pages show as "Noe gikk galt".
    queryCache: new QueryCache({
      onError: (error) => logUsage('client_error', `Lasting feilet: ${error.message}`),
    }),
  });
}
