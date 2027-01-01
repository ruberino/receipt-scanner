import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

const TEMPLATE = new URL('./src/client/serviceWorker.js', import.meta.url);

/** Writes `sw.js` with every built file in it. The version is a hash of their contents, so any
 * change to the app changes `sw.js`, which is what makes a browser install the new one. */
export function writeServiceWorker(outDir: string): void {
  const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(outDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .filter((file) => file !== 'sw.js')
    .sort();

  const hash = createHash('sha256');
  const template = readFileSync(TEMPLATE, 'utf-8');
  hash.update(template);
  for (const file of files) {
    hash.update(file).update(readFileSync(path.join(outDir, file)));
  }

  const header = [
    `const VERSION = ${JSON.stringify(hash.digest('hex').slice(0, 16))};`,
    `const FILES = ${JSON.stringify(files.map((file) => `/${file}`))};`,
  ].join('\n');
  writeFileSync(path.join(outDir, 'sw.js'), `${header}\n${template}`);
}

export function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      writeServiceWorker(outDir);
    },
  };
}
