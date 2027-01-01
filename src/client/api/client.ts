import { NETWORK_MESSAGE, routePattern } from '../../shared/usage.ts';
import { logNetworkFailure, logUsage, noteServerReached } from '../lib/usage.ts';

export type ApiErrorBody = {
  code: string;
  message: string;
  details?: unknown;
  requestId: string;
};

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly requestId: string;

  constructor(status: number, error: ApiErrorBody) {
    super(error.message);
    this.status = status;
    this.code = error.code;
    this.details = error.details;
    this.requestId = error.requestId;
  }
}

const FALLBACK_ERROR: ApiErrorBody = { code: 'INTERNAL', message: 'Noe gikk galt', requestId: '' };

const NETWORK_ERROR: ApiErrorBody = { code: 'NETWORK', message: NETWORK_MESSAGE, requestId: '' };

/** For the requests a person stands waiting for in a store with poor coverage. */
export const REQUEST_TIMEOUT_MS = 8000;

/** No coverage, a request that hung, or a gateway with no app behind it. A `SyntaxError` is a
 * page that is not ours answering, such as a wifi login page. */
export function isUnreachable(error: unknown): boolean {
  return (
    error instanceof SyntaxError ||
    (error instanceof ApiRequestError && [0, 502, 503, 504].includes(error.status))
  );
}

/** The text for a page that could not load its data. */
export function loadErrorText(error: unknown, fallback: string): string {
  return isUnreachable(error) ? 'Uten nett. Denne siden krever dekning.' : fallback;
}

let onUnauthorized: (() => void) | null = null;

export function setOnUnauthorized(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

const LOGIN_PATH = '/api/auth/login';

const SLOW_AFTER_MS = 1000;
/** Waiting on a model or an outside service is not news. Image uploads do not go through here. */
const SLOW_BY_DESIGN = /\/(proposals|prices|rematch)$/;

async function loggedFetch(path: string, init: RequestInit): Promise<Response> {
  const route = routePattern(path);
  const call = `${init.method ?? 'GET'} ${route}`;
  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    logNetworkFailure(`${call} network`);
    throw new ApiRequestError(0, NETWORK_ERROR);
  }
  noteServerReached();
  if (response.status >= 500) {
    logUsage('api_error', `${call} ${response.status}`);
  }
  const durationMs = Date.now() - startedAt;
  if (durationMs > SLOW_AFTER_MS && !SLOW_BY_DESIGN.test(route)) {
    logUsage('slow', call, durationMs);
  }
  return response;
}

async function parseErrorBody(response: Response): Promise<ApiErrorBody> {
  try {
    const body = (await response.json()) as { error: ApiErrorBody };
    return body.error;
  } catch {
    return FALLBACK_ERROR;
  }
}

export async function fetchJson<T>(
  path: string,
  init: RequestInit = {},
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<T> {
  // Fastify rejects a request that declares Content-Type: application/json but sends no body
  // (e.g. a DELETE with no payload), so only set it when there actually is a body to parse.
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  // Covers the body too: on poor coverage the headers may arrive and the rest never.
  const controller = timeoutMs === undefined ? null : new AbortController();
  const timer = controller === null ? undefined : setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await loggedFetch(path, {
      ...init,
      credentials: 'same-origin',
      headers,
      ...(controller === null ? {} : { signal: controller.signal }),
    });

    if (!response.ok) {
      const errorBody = await parseErrorBody(response);
      if (response.status === 401 && path !== LOGIN_PATH) {
        onUnauthorized?.();
      }
      throw new ApiRequestError(response.status, errorBody);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Multipart upload with progress via XMLHttpRequest; fetch has no upload-progress event. */
export function uploadFile(
  path: string,
  file: File | Blob,
  onProgress?: (fraction: number) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress?.(event.loaded / event.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.responseText === '' ? undefined : (JSON.parse(xhr.responseText) as unknown));
        return;
      }

      let errorBody: ApiErrorBody;
      try {
        errorBody = (JSON.parse(xhr.responseText) as { error: ApiErrorBody }).error;
      } catch {
        errorBody = FALLBACK_ERROR;
      }
      if (xhr.status === 401) {
        onUnauthorized?.();
      }
      reject(new ApiRequestError(xhr.status, errorBody));
    };

    xhr.onerror = () => {
      reject(new ApiRequestError(0, NETWORK_ERROR));
    };

    const formData = new FormData();
    formData.append('image', file);
    xhr.send(formData);
  });
}
