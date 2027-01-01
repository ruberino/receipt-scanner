import type { IncomingMessage } from 'node:http';

/** The port the page is published on; the only addresses a browser may use for it. */
const HOSTS = new Set(['127.0.0.1:6080', 'localhost:6080']);
const ORIGINS = new Set([...HOSTS].map((host) => `http://${host}`));

/** Another host name that resolves to this PC (DNS rebinding) is not us. */
export function ownHost(request: IncomingMessage): boolean {
  return HOSTS.has(request.headers.host ?? '');
}

/** For requests that act: any site the owner visits can send one to localhost. */
export function ownOrigin(request: IncomingMessage): boolean {
  return ownHost(request) && ORIGINS.has(request.headers.origin ?? '');
}
