import type { Readable, Writable } from 'node:stream';

const TIMEOUT_MS = 5 * 60 * 1000;

type Pending = { resolve(result: unknown): void; reject(error: Error): void };

/** The DevTools protocol over `--remote-debugging-pipe`: NUL-terminated JSON, no open port. */
export function connectCdp(write: Writable, read: Readable) {
  let lastId = 0;
  let buffered = '';
  let closed = false;
  const pending = new Map<number, Pending>();

  const close = () => {
    closed = true;
    pending.forEach(({ reject }) => reject(new Error('Nettleseren ble lukket')));
    pending.clear();
  };
  write.on('error', close);
  read.on('error', close);
  read.on('close', close);
  read.setEncoding('utf8');
  read.on('data', (chunk: string) => {
    const messages = (buffered + chunk).split('\0');
    buffered = messages.pop() ?? '';
    for (const message of messages) {
      const { id, result, error } = JSON.parse(message) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
      };
      const waiter = id === undefined ? undefined : pending.get(id);
      if (!waiter) {
        continue;
      }
      pending.delete(id!);
      if (error) {
        waiter.reject(new Error(error.message));
      } else {
        waiter.resolve(result);
      }
    }
  });

  return function send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (closed) {
      return Promise.reject(new Error('Nettleseren ble lukket'));
    }
    const id = ++lastId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Nettleseren svarte ikke (${method})`));
      }, TIMEOUT_MS);
      pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      write.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  };
}
