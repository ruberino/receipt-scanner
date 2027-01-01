import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The worker runs against fake caches and a fake network (ADR-0027). The build puts VERSION and
// FILES in front of the file, which is what `load` does here.

const ORIGIN = 'https://app.test';
const source = readFileSync(new URL('../../src/client/serviceWorker.js', import.meta.url), 'utf-8');

type Handler = (event: unknown) => void;

let stores: Map<string, Map<string, string>>;
let network: (url: string) => Promise<Response>;

class FakeRequest {
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
}

const caches = {
  open: async (name: string) => {
    const store = stores.get(name) ?? new Map<string, string>();
    stores.set(name, store);
    return {
      addAll: async (requests: FakeRequest[]) => {
        const bodies = await Promise.all(
          requests.map(async (request) => (await network(request.url)).text()),
        );
        requests.forEach((request, index) => store.set(request.url, bodies[index]!));
      },
      match: async (path: string) => {
        const body = store.get(path);
        return body === undefined ? undefined : new Response(body);
      },
    };
  },
  keys: async () => [...stores.keys()],
  delete: async (name: string) => stores.delete(name),
};

function load(version: string, files: string[]) {
  const handlers = new Map<string, Handler>();
  const self = {
    location: { origin: ORIGIN },
    clients: { claim: vi.fn() },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
  };
  new Function('self', 'caches', 'fetch', 'Request', 'VERSION', 'FILES', source)(
    self,
    caches,
    (request: { url: string }) => network(request.url),
    FakeRequest,
    version,
    files,
  );

  async function lifecycle(type: string) {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  }

  /** `undefined` means the worker left the request to the browser. */
  function request(path: string, init: { mode?: string; method?: string } = {}) {
    let response: Promise<Response> | undefined;
    handlers.get('fetch')!({
      request: { url: new URL(path, ORIGIN).href, mode: 'cors', method: 'GET', ...init },
      respondWith: (promise: Promise<Response>) => (response = promise),
    });
    return response?.then((result) => result.text());
  }

  return {
    install: () => lifecycle('install'),
    activate: () => lifecycle('activate'),
    request,
  };
}

const deployed = (build: string) => (url: string) =>
  Promise.resolve(new Response(`${build} ${new URL(url, ORIGIN).pathname}`));
const offline = () => Promise.reject(new TypeError('offline'));

const FILES = ['/index.html', '/assets/app-1.js'];

describe('the service worker (T64)', () => {
  beforeEach(() => {
    stores = new Map();
    network = deployed('one');
  });

  it('serves the page and its assets without network', async () => {
    const worker = load('one', FILES);
    await worker.install();
    network = offline;

    expect(await worker.request('/', { mode: 'navigate' })).toBe('one /index.html');
    expect(await worker.request('/receipts', { mode: 'navigate' })).toBe('one /index.html');
    expect(await worker.request('/assets/app-1.js')).toBe('one /assets/app-1.js');
  });

  it('takes the page from the network when it answers', async () => {
    const worker = load('one', FILES);
    await worker.install();
    network = deployed('two');

    expect(await worker.request('/', { mode: 'navigate' })).toBe('two /');
  });

  it('serves the cached page when the server only gives a gateway error', async () => {
    const worker = load('one', FILES);
    await worker.install();
    network = () => Promise.resolve(new Response('bad gateway', { status: 502 }));

    expect(await worker.request('/', { mode: 'navigate' })).toBe('one /index.html');
  });

  it('leaves the API alone, the login included', async () => {
    const worker = load('one', FILES);
    await worker.install();

    expect(worker.request('/api/shopping-lists/current')).toBeUndefined();
    expect(worker.request('/api/auth/login', { method: 'POST' })).toBeUndefined();
    expect(worker.request('/api/auth/me', { mode: 'navigate' })).toBeUndefined();
    expect(worker.request('https://elsewhere.test/x')).toBeUndefined();
  });

  it('replaces the old build whole when a new one is installed', async () => {
    await load('one', FILES).install();
    stores.set('another-cache', new Map());
    network = deployed('two');
    const worker = load('two', ['/index.html', '/assets/app-2.js']);

    await worker.install();
    await worker.activate();
    network = offline;

    expect([...stores.keys()]).toEqual(['another-cache', 'kvitteringer-shell-two']);
    expect(await worker.request('/', { mode: 'navigate' })).toBe('two /index.html');
    expect(await worker.request('/assets/app-2.js')).toBe('two /assets/app-2.js');
  });

  it('keeps the old build when the new one cannot be fetched whole', async () => {
    await load('one', FILES).install();
    network = (url) => (url.includes('app-2') ? offline() : deployed('two')(url));

    await expect(load('two', ['/index.html', '/assets/app-2.js']).install()).rejects.toThrow();

    expect(stores.get('kvitteringer-shell-two')?.size).toBe(0);
    expect(stores.get('kvitteringer-shell-one')?.size).toBe(2);
  });
});
