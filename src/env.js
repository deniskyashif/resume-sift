import { existsSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Compiled Bun executables run from a virtual filesystem ($bunfs / ~BUN); data then lives next to the executable.
export const IS_COMPILED = /\$bunfs|~BUN/.test(import.meta.url);
const SOURCE_ROOT = path.resolve(import.meta.dirname, '..');

// pdfjs warns about its optional canvas dependency, which is only needed for rendering, not text extraction.
const warn = console.warn;
console.warn = (...args) => {
  if (/@napi-rs\/canvas|Cannot polyfill/.test(String(args[0]))) return;
  warn(...args);
};

export const DATA_DIR = path.resolve(process.env.DATA_DIR || (IS_COMPILED ? path.dirname(process.execPath) : SOURCE_ROOT));
export const ENV_FILE = path.join(DATA_DIR, '.env');

const ENV_TEMPLATE = `AZURE_OPENAI_ENDPOINT=https://<your-resource>.openai.azure.com
AZURE_OPENAI_API_KEY=
AZURE_OPENAI_DEPLOYMENT=gpt-4o
AZURE_OPENAI_API_VERSION=2024-10-21

# Optional
PORT=3000
CONCURRENCY=8
RERANK_TOP=15
# Share of the final score that comes from resume presentation (0-1)
PRESENTATION_WEIGHT=0.15
`;

/** @param {string} text */
function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

if (!existsSync(ENV_FILE)) {
  const example = path.join(DATA_DIR, '.env.example');
  try {
    if (existsSync(example)) copyFileSync(example, ENV_FILE);
    else writeFileSync(ENV_FILE, ENV_TEMPLATE);
    console.log(`Created ${ENV_FILE}. Fill in your Azure OpenAI settings and restart.`);
  } catch (err) {
    console.warn(`Could not create ${ENV_FILE}: ${err instanceof Error ? err.message : err}`);
  }
}

try {
  // Real environment variables take precedence over .env
  for (const [k, v] of Object.entries(parseEnv(readFileSync(ENV_FILE, 'utf8')))) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
} catch {
  // no .env, rely on the environment
}
