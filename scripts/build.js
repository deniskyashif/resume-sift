// Builds standalone executables with Bun. Usage: bun scripts/build.js [target ...]
// Targets default to all platforms; pass e.g. bun-darwin-arm64 to build just one.
import { readdir, readFile, writeFile, rm, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST = path.join(ROOT, 'dist');
const ASSETS = path.join(ROOT, 'src', 'assets.gen.js');

const TARGETS = {
  'bun-darwin-arm64': 'resumesift-macos-arm64',
  'bun-darwin-x64': 'resumesift-macos-x64',
  'bun-windows-x64': 'resumesift-windows-x64.exe',
  'bun-linux-x64': 'resumesift-linux-x64',
};

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    out.push(...(e.isDirectory() ? await walk(p) : [p]));
  }
  return out;
}

// Inline the UI files (all text) into a module so they are embedded in the executable.
const assets = {};
for (const file of await walk(PUBLIC_DIR)) {
  assets['/' + path.relative(PUBLIC_DIR, file).split(path.sep).join('/')] = await readFile(file, 'utf8');
}
await writeFile(ASSETS, `export default ${JSON.stringify(assets)};\n`);

const targets = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TARGETS);
await mkdir(DIST, { recursive: true });
try {
  for (const target of targets) {
    const name = TARGETS[target];
    if (!name) {
      throw new Error(`Unknown target ${target}. Known: ${Object.keys(TARGETS).join(', ')}`);
    }
    const outfile = path.join(DIST, name);
    await rm(outfile, { force: true });
    const proc = Bun.spawnSync(
      [
        'bun',
        'build',
        path.join(ROOT, 'server.js'),
        '--compile',
        '--minify',
        `--target=${target}`,
        `--outfile=${outfile}`,
      ],
      {
        stdout: 'inherit',
        stderr: 'inherit',
      },
    );
    if (proc.exitCode !== 0) {
      throw new Error(`Build failed for ${target}`);
    }
  }
  // Ship a ready-to-fill .env next to the executables.
  await copyFile(path.join(ROOT, '.env.example'), path.join(DIST, '.env'));
} finally {
  await rm(ASSETS, { force: true });
}
