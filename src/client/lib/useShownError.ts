import { useEffect } from 'react';
import { logUsage } from './usage.ts';

/** Records a form's own error message when it appears. */
export function useShownError(message: string | null): void {
  useEffect(() => {
    if (message !== null) {
      logUsage('client_error', message);
    }
  }, [message]);
}
