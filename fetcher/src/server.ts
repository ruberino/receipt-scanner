import { readFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { ownHost, ownOrigin } from './access.ts';

export type PageServerOptions = {
  status(): unknown;
  fetchNow(): void;
  /** Whether a login is needed, and so the browser view is running. */
  viewOpen(): boolean;
  vncPort: number;
  publicDir: string;
  novncDir: string;
};

const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self' ws://127.0.0.1:6080 ws://localhost:6080; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
};

const PAGES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/page.js': ['page.js', 'text/javascript; charset=utf-8'],
};

const NOVNC_FILE = /^\/novnc\/((?:core|vendor)(?:\/[\w-][\w.-]*)+\.js)$/;

export function createPageServer(options: PageServerOptions) {
  const viewers = new Set<Duplex>();

  function reply(
    response: http.ServerResponse,
    status: number,
    body: string | Buffer = '',
    type = 'text/plain',
  ) {
    response.writeHead(status, { ...HEADERS, 'content-type': type });
    response.end(body);
  }

  async function file(response: http.ServerResponse, name: string, type: string) {
    try {
      reply(response, 200, await readFile(name), type);
    } catch {
      reply(response, 404);
    }
  }

  const server = http.createServer((request, response) => {
    const url = request.url?.split('?')[0] ?? '';
    if (request.method === 'POST') {
      if (!ownOrigin(request)) {
        return reply(response, 403);
      }
      if (url !== '/hent') {
        return reply(response, 404);
      }
      options.fetchNow();
      return reply(response, 202);
    }
    if (!ownHost(request)) {
      return reply(response, 403);
    }
    if (url === '/status') {
      return reply(response, 200, JSON.stringify(options.status()), 'application/json');
    }
    const page = PAGES[url];
    if (page) {
      return void file(response, path.join(options.publicDir, page[0]), page[1]);
    }
    const novnc = NOVNC_FILE.exec(url);
    if (novnc) {
      return void file(response, path.join(options.novncDir, novnc[1]!), 'text/javascript');
    }
    return reply(response, 404);
  });

  function refuse(socket: Duplex, status: string) {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!ownOrigin(request)) {
      return refuse(socket, '403 Forbidden');
    }
    if (request.url !== '/websockify') {
      return refuse(socket, '404 Not Found');
    }
    if (!options.viewOpen()) {
      return refuse(socket, '503 Service Unavailable');
    }
    const upstream = net.connect(options.vncPort, '127.0.0.1', () => {
      const headers = [];
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        headers.push(`${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}`);
      }
      upstream.write(`GET /websockify HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    viewers.add(socket);
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('close', () => {
      viewers.delete(socket);
      upstream.destroy();
    });
  });

  return {
    server,
    disconnectViewers: () => viewers.forEach((socket) => socket.destroy()),
  };
}
