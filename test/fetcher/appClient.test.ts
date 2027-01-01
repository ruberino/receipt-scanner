import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppClient } from '../../fetcher/src/appClient.ts';
import { createTestApp } from '../helpers/createTestApp.ts';

const receipt = {
  source: 'trumf' as const,
  ref: 'made-up-1',
  storeName: 'Testbutikk',
  purchasedAt: '2020-03-09',
  total: 40,
  lines: [
    {
      text: 'Testmelk',
      kind: 'item' as const,
      quantity: 2,
      unit: 'stk' as const,
      unitPrice: 20,
      totalPrice: 40,
    },
  ],
};

let app: FastifyInstance | undefined;
afterEach(async () => app?.close());

async function listen(): Promise<string> {
  app = createTestApp();
  return app.listen({ port: 0, host: '127.0.0.1' });
}

describe('createAppClient', () => {
  it('imports a receipt once and recognises it the second time', async () => {
    const client = createAppClient(await listen(), 'test-password-123');
    expect(await client.isUp()).toBe(true);
    expect(await client.importReceipts([receipt])).toEqual({
      created: ['2020-03-09'],
      existing: 0,
      errors: [],
    });
    expect(await client.importReceipts([receipt])).toEqual({
      created: [],
      existing: 1,
      errors: [],
    });
  });

  it('says that the password is wrong', async () => {
    const client = createAppClient(await listen(), 'another-password');
    await expect(client.importReceipts([receipt])).rejects.toThrow(
      'Innlogging i appen feilet (401)',
    );
  });

  it('reports a refused receipt and goes on with the rest', async () => {
    const client = createAppClient(await listen(), 'test-password-123');
    const result = await client.importReceipts([{ ...receipt, ref: 'bad', total: 99 }, receipt]);
    expect(result.created).toEqual(['2020-03-09']);
    expect(result.errors).toEqual([
      '2020-03-09: appen svarte 400 (Summen av linjene stemmer ikke med totalen)',
    ]);
  });
});
