import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTION_SLUGS } from '../../src/shared/usage.ts';

describe('action slugs', () => {
  it('each have a button in the client', () => {
    const root = path.resolve(process.cwd(), 'src/client');
    const source = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx'))
      .map((file) => readFileSync(path.join(root, file), 'utf8'))
      .join('\n');

    expect(ACTION_SLUGS.filter((slug) => !source.includes(`data-usage="${slug}"`))).toEqual([]);
  });
});
