import { ApiRequestError } from '../api/client.ts';
import { logUsage } from './usage.ts';

/** The client shows `message` for a 4xx (ADR behaviour); anything else gets a generic message.
 * Called only for a message that is about to be shown, so it also records it (T59). */
export function apiErrorMessage(error: unknown): string {
  const message = error instanceof ApiRequestError ? error.message : 'Noe gikk galt';
  logUsage('client_error', message);
  return message;
}
