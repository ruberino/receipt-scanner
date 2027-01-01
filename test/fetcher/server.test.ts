import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPageServer } from '../../fetcher/src/server.ts';

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

async function listening(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => server.close());
  return (server.address() as net.AddressInfo).port;
}

async function start({ viewOpen = true } = {}) {
  const fetches: number[] = [];
  const upstream: string[] = [];
  const vncPort = await listening(
    net.createServer((socket) => {
      socket.once('data', (data) => {
        upstream.push(data.toString());
        socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n');
      });
    }),
  );
  const page = createPageServer({
    status: () => ({ phase: 'idle' }),
    fetchNow: () => void fetches.push(1),
    viewOpen: () => viewOpen,
    vncPort,
    publicDir: path.resolve('fetcher/public'),
    novncDir: path.resolve('fetcher/public'),
  });
  const port = await listening(page.server);
  return { port, fetches, upstream };
}

type Headers = Record<string, string>;

function request(port: number, method: string, url: string, headers: Headers): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, method, path: url, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

function upgrade(port: number, headers: Headers): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const lines = Object.entries({ Connection: 'Upgrade', Upgrade: 'websocket', ...headers });
      socket.write(
        `GET /websockify HTTP/1.1\r\n${lines.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`,
      );
    });
    socket.once('data', (data) => {
      resolve(data.toString().split('\r\n')[0] ?? '');
      socket.destroy();
    });
    socket.on('error', reject);
  });
}

const OWN = { host: '127.0.0.1:6080', origin: 'http://127.0.0.1:6080' };
const REFUSED: [string, Headers][] = [
  ['a foreign origin', { ...OWN, origin: 'https://example.com' }],
  ['another local port', { ...OWN, origin: 'http://localhost:8080' }],
  ['an opaque origin', { ...OWN, origin: 'null' }],
  ['no origin', { host: OWN.host }],
  ['a rebound host name', { ...OWN, host: 'evil.example:6080' }],
];

describe('the local page server', () => {
  it('starts a fetch for its own two addresses', async () => {
    const { port, fetches } = await start();
    expect(await request(port, 'POST', '/hent', OWN)).toBe(202);
    const local = { host: 'localhost:6080', origin: 'http://localhost:6080' };
    expect(await request(port, 'POST', '/hent', local)).toBe(202);
    expect(fetches).toHaveLength(2);
  });

  it.each(REFUSED)('refuses a POST with %s', async (_name, headers) => {
    const { port, fetches } = await start();
    expect(await request(port, 'POST', '/hent', headers)).toBe(403);
    expect(fetches).toHaveLength(0);
  });

  it.each(REFUSED)('refuses a WebSocket with %s', async (_name, headers) => {
    const { port, upstream } = await start();
    expect(await upgrade(port, headers)).toContain('403');
    expect(upstream).toHaveLength(0);
  });

  it('passes an own WebSocket on to the login view', async () => {
    const { port, upstream } = await start();
    expect(await upgrade(port, OWN)).toContain('101');
    expect(upstream[0]).toContain('GET /websockify HTTP/1.1');
  });

  it('has no WebSocket while no login is needed', async () => {
    const { port, upstream } = await start({ viewOpen: false });
    expect(await upgrade(port, OWN)).toContain('503');
    expect(upstream).toHaveLength(0);
  });

  it('cannot be framed and does not answer other host names', async () => {
    const { port } = await start();
    expect(await request(port, 'GET', '/', { host: 'evil.example:6080' })).toBe(403);
    const headers = await new Promise<http.IncomingHttpHeaders>((resolve) =>
      http.get({ port, path: '/', headers: { host: OWN.host } }, (res) => {
        res.resume();
        resolve(res.headers);
      }),
    );
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('serves no file outside its folders', async () => {
    const { port } = await start();
    expect(await request(port, 'GET', '/novnc/core/../../package.json', OWN)).toBe(404);
    expect(await request(port, 'GET', '/novnc/core/%2e%2e/%2e%2e/package.json', OWN)).toBe(404);
  });
});
