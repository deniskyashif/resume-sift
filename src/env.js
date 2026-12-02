import { existsSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

// Compiled Bun executables run from a virtual filesystem ($bunfs / ~BUN); data then lives next to the executable.
export const IS_COMPILED = /\$bunfs|~BUN/.test(import.meta.url);
const SOURCE_ROOT = path.resolve(import.meta.dirname, '..');

// pdfjs warns about its optional canvas dependency, which is only needed for rendering, not text extraction.
const warn = console.warn;
console.warn = (...args) => {
  if (/@napi-rs\/canvas|Cannot polyfill/.test(String(args[0]))) {
    return;
  }
  warn(...args);
};

// Where the app itself lives: the project root, or the folder holding the compiled executable.
export const APP_DIR = IS_COMPILED ? path.dirname(process.execPath) : SOURCE_ROOT;
// All generated and user data (runs, cache, uploads, resumes) lives in this one folder.
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(APP_DIR, 'data'));
export const ENV_FILE = path.resolve(process.env.ENV_FILE || path.join(APP_DIR, '.env'));

const ENV_TEMPLATE = `# Model provider: azure (Azure OpenAI) or openai (OpenAI or any OpenAI-compatible server)
LLM_PROVIDER=azure

# Azure OpenAI
AZURE_OPENAI_ENDPOINT=https://<your-resource>.openai.azure.com
AZURE_OPENAI_API_KEY=
AZURE_OPENAI_DEPLOYMENT=gpt-4o
AZURE_OPENAI_API_VERSION=2024-10-21

# OpenAI or compatible. Leave OPENAI_BASE_URL empty for OpenAI itself, or set it for another server,
# e.g. http://localhost:11434/v1 (Ollama), http://localhost:1234/v1 (LM Studio) or https://openrouter.ai/api/v1
OPENAI_BASE_URL=
OPENAI_API_KEY=
OPENAI_MODEL=

# Optional
PORT=3000
CONCURRENCY=8
# Candidates whose scores are within this many points are compared side by side to break the tie (0-10)
TIE_MARGIN=3
# Share of the final score that comes from resume presentation (0-1)
PRESENTATION_WEIGHT=0.15
# Optional prices per 1M tokens for cost estimates, in your billing currency
PRICE_INPUT_PER_1M=
PRICE_OUTPUT_PER_1M=
`;

/** @param {string} text */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) {
      continue;
    }
    const key = line
      .slice(0, eq)
      .trim()
      .replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

if (!existsSync(ENV_FILE)) {
  const example = path.join(APP_DIR, '.env.example');
  try {
    if (existsSync(example)) {
      copyFileSync(example, ENV_FILE);
    } else {
      writeFileSync(ENV_FILE, ENV_TEMPLATE);
    }
    console.log(`Created ${ENV_FILE}. Fill in your model provider settings in the browser or in this file.`);
  } catch (err) {
    console.warn(`Could not create ${ENV_FILE}: ${err instanceof Error ? err.message : err}`);
  }
}

const ORIGINAL_ENV = { ...process.env };
/** @type {Record<string, string>} */
let fileValues = {};

try {
  fileValues = parseEnv(readFileSync(ENV_FILE, 'utf8'));
  // Real environment variables take precedence over .env
  for (const [k, v] of Object.entries(fileValues)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
    }
  }
} catch {
  // no .env, rely on the environment
}

/**
 * Whether the real environment sets this key, so .env (and the settings page) can't change it. `node --env-file`
 * copies .env into the environment, so a value equal to the file's doesn't count.
 * @param {string} key
 */
export const isEnvLocked = (key) => ORIGINAL_ENV[key] !== undefined && ORIGINAL_ENV[key] !== fileValues[key];

/** @param {string} value */
const quote = (value) => (/[\s#'"]/.test(value) ? `"${value}"` : value);

/**
 * Sets keys in .env text, keeping comments, other keys and line order. Missing keys are appended.
 * @param {string} text
 * @param {Record<string, string>} values
 */
export function applyEnvUpdates(text, values) {
  const pending = new Map(Object.entries(values));
  const lines = text.split(/\r?\n/).map((raw) => {
    const m = /^\s*(export\s+)?([\w.-]+)\s*=/.exec(raw);
    if (!m || raw.trim().startsWith('#') || !pending.has(m[2])) {
      return raw;
    }
    const line = `${m[1] || ''}${m[2]}=${quote(/** @type {string} */ (pending.get(m[2])))}`;
    pending.delete(m[2]);
    return line;
  });
  while (lines.length && lines.at(-1) === '') {
    lines.pop();
  }
  for (const [k, v] of pending) {
    lines.push(`${k}=${quote(v)}`);
  }
  return lines.join(text.includes('\r\n') ? '\r\n' : '\n') + (text.includes('\r\n') ? '\r\n' : '\n');
}

/**
 * Writes the given keys to .env and applies them to the running process.
 * @param {Record<string, string>} values
 */
export async function updateEnvFile(values) {
  let text = '';
  try {
    text = readFileSync(ENV_FILE, 'utf8');
  } catch {
    text = ENV_TEMPLATE;
  }
  await writeFile(ENV_FILE, applyEnvUpdates(text, values));
  Object.assign(process.env, values);
  Object.assign(fileValues, values);
}
