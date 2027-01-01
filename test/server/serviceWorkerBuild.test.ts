import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeServiceWorker } from '../../vite.serviceWorker.ts';

describe('writeServiceWorker (T64)', () => {
  let outDir: string;

  beforeEach(() => {
    outDir = mkdtempSync(path.join(tmpdir(), 'sw-'));
    mkdirSync(path.join(outDir, 'assets'));
    writeFileSync(path.join(outDir, 'index.html'), '<script src="/assets/app-1.js"></script>');
    writeFileSync(path.join(outDir, 'assets', 'app-1.js'), 'one');
  });

  afterEach(() => rmSync(outDir, { recursive: true, force: true }));

  const build = () => {
    writeServiceWorker(outDir);
    return readFileSync(path.join(outDir, 'sw.js'), 'utf-8');
  };

  it('lists every built file, not itself', () => {
    build();

    expect(build()).toContain('const FILES = ["/assets/app-1.js","/index.html"];');
  });

  it('changes sw.js when a file changes, and only then', () => {
    const first = build();
    expect(build()).toBe(first);

    writeFileSync(path.join(outDir, 'assets', 'app-1.js'), 'two');

    expect(build()).not.toBe(first);
  });
});
