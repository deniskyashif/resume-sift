// Copies the browser builds of Preact and htm into public/vendor so the UI runs without a bundler.
// Run after upgrading preact or htm: npm run vendor
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public', 'vendor');
const FILES = {
  'node_modules/preact/dist/preact.mjs': 'preact.mjs',
  'node_modules/preact/hooks/dist/hooks.mjs': 'preact-hooks.mjs',
  'node_modules/htm/dist/htm.mjs': 'htm.mjs',
};

await mkdir(OUT, { recursive: true });
for (const [from, to] of Object.entries(FILES)) {
  await copyFile(path.join(ROOT, from), path.join(OUT, to));
  console.log(`${from} -> public/vendor/${to}`);
}
