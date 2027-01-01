import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CURRENT_SHOPPING_LIST_KEY, sendPendingChecks } from './checkSync.ts';

const RETRY_MS = 15_000;

/** Sends what was checked off without coverage: when the app opens, comes to the front or gets
 * the network back, and on an interval, since poor coverage raises no event. */
export function useSyncPendingChecks(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    const send = () => {
      if (document.visibilityState !== 'hidden') {
        void sendPendingChecks(queryClient);
      }
    };
    const refresh = () => {
      send();
      void queryClient.invalidateQueries({ queryKey: CURRENT_SHOPPING_LIST_KEY });
    };

    send();
    const interval = setInterval(send, RETRY_MS);
    document.addEventListener('visibilitychange', send);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', send);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, [queryClient]);
}
