import type { Receipt } from './convert.ts';
import { renderReceipt } from './image.ts';

export type ImportOutcome = { created: string[]; existing: number; errors: string[] };

const TIMEOUT_MS = 5 * 60 * 1000;

export function createAppClient(baseUrl: string, password: string) {
  const post = (path: string, body: unknown, cookie = '') =>
    fetch(new URL(path, baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  async function login(): Promise<string> {
    const response = await post('/api/auth/login', { password });
    if (!response.ok) {
      throw new Error(`Innlogging i appen feilet (${response.status})`);
    }
    return response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ');
  }

  return {
    isUp(): Promise<boolean> {
      return fetch(new URL('/api/health', baseUrl), { signal: AbortSignal.timeout(5000) }).then(
        (response) => response.ok,
        () => false,
      );
    },

    /** The app answers `exists` for what it has, so everything fetched can be sent every time. */
    async importReceipts(receipts: Receipt[]): Promise<ImportOutcome> {
      const outcome: ImportOutcome = { created: [], existing: 0, errors: [] };
      if (receipts.length === 0) {
        return outcome;
      }
      const cookie = await login();
      for (const receipt of receipts) {
        const imageBase64 = (await renderReceipt(receipt)).toString('base64');
        const response = await post('/api/receipts/import', { ...receipt, imageBase64 }, cookie);
        if (response.status === 201) {
          outcome.created.push(receipt.purchasedAt);
        } else if (response.status === 200) {
          outcome.existing++;
        } else {
          const body = (await response.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          const message = body?.error?.message ?? 'uten forklaring';
          outcome.errors.push(
            `${receipt.purchasedAt}: appen svarte ${response.status} (${message})`,
          );
        }
      }
      return outcome;
    },
  };
}
