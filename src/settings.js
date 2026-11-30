import { isEnvLocked, updateEnvFile } from './env.js';
import { DEFAULT_PRESENTATION_WEIGHT, DEFAULT_TIE_MARGIN } from './score.js';

export { DEFAULT_PRESENTATION_WEIGHT, DEFAULT_TIE_MARGIN };
export const DEFAULT_CONCURRENCY = 8;
export const DEFAULT_API_VERSION = '2024-10-21';

/** @param {string | undefined} raw @param {number} fallback @param {number} min @param {number} max */
function num(raw, fallback, min, max) {
  const n = Number(raw);
  return raw === undefined || raw === '' || !Number.isFinite(n) ? fallback : Math.min(max, Math.max(min, n));
}

// Read on every use so changes from the settings page apply without a restart.
export const presentationWeight = () => num(process.env.PRESENTATION_WEIGHT, DEFAULT_PRESENTATION_WEIGHT, 0, 1);
export const tieMargin = () => num(process.env.TIE_MARGIN, DEFAULT_TIE_MARGIN, 0, 10);
export const concurrency = () => Math.round(num(process.env.CONCURRENCY, DEFAULT_CONCURRENCY, 1, 64));
/** @returns {{ input: number | null, output: number | null }} Price per 1M tokens, null when not set. */
export const prices = () => ({
  input: process.env.PRICE_INPUT_PER_1M ? num(process.env.PRICE_INPUT_PER_1M, 0, 0, 1e6) : null,
  output: process.env.PRICE_OUTPUT_PER_1M ? num(process.env.PRICE_OUTPUT_PER_1M, 0, 0, 1e6) : null,
});

/**
 * @typedef {object} SettingDef
 * @property {string} env
 * @property {'text' | 'secret' | 'int' | 'number'} type
 * @property {boolean} [required]
 * @property {number} [min]
 * @property {number} [max]
 * @property {string} [default]
 */

/** @type {Record<string, SettingDef>} */
export const SETTINGS = {
  endpoint: { env: 'AZURE_OPENAI_ENDPOINT', type: 'text', required: true },
  apiKey: { env: 'AZURE_OPENAI_API_KEY', type: 'secret', required: true },
  deployment: { env: 'AZURE_OPENAI_DEPLOYMENT', type: 'text', required: true },
  apiVersion: { env: 'AZURE_OPENAI_API_VERSION', type: 'text', default: DEFAULT_API_VERSION },
  concurrency: { env: 'CONCURRENCY', type: 'int', min: 1, max: 64, default: String(DEFAULT_CONCURRENCY) },
  tieMargin: { env: 'TIE_MARGIN', type: 'number', min: 0, max: 10, default: String(DEFAULT_TIE_MARGIN) },
  presentationWeight: {
    env: 'PRESENTATION_WEIGHT',
    type: 'number',
    min: 0,
    max: 1,
    default: String(DEFAULT_PRESENTATION_WEIGHT),
  },
  priceInput: { env: 'PRICE_INPUT_PER_1M', type: 'number', min: 0, max: 1e6 },
  priceOutput: { env: 'PRICE_OUTPUT_PER_1M', type: 'number', min: 0, max: 1e6 },
};

/**
 * Current settings for the UI. The API key is never returned, only whether it is set and its last characters.
 * @returns {import('./types.js').Settings}
 */
export function readSettings() {
  /** @type {Record<string, string>} */
  const values = {};
  /** @type {string[]} */
  const locked = [];
  for (const [name, def] of Object.entries(SETTINGS)) {
    if (isEnvLocked(def.env)) {
      locked.push(name);
    }
    // The .env template ships with placeholders like https://<your-resource>.openai.azure.com
    if (def.type !== 'secret') {
      values[name] = (process.env[def.env] || def.default || '').replace(/.*<[^>]*>.*/, '');
    }
  }
  const key = process.env.AZURE_OPENAI_API_KEY || '';
  return { values, hasKey: Boolean(key), keyHint: key.length > 8 ? key.slice(-4) : '', locked };
}

/**
 * Validates submitted settings and returns them as env values. Errors are thrown as messages for the user.
 * An empty API key keeps the current one.
 * @param {Record<string, unknown>} input
 * @returns {Record<string, string>}
 */
export function validateSettings(input) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, def] of Object.entries(SETTINGS)) {
    const raw = input[name];
    if (raw === undefined || raw === null) {
      continue;
    }
    const value = String(raw).trim();
    if (/[\r\n"]/.test(value)) {
      throw new Error(`${name} contains invalid characters`);
    }
    if (def.type === 'secret' && !value) {
      continue;
    }
    if (!value) {
      if (def.required) {
        throw new Error(`${name} is required`);
      }
      // Optional settings without a default (e.g. prices) can be cleared.
      if (!isEnvLocked(def.env)) {
        out[def.env] = def.default || '';
      }
      continue;
    }
    if (def.type === 'int' || def.type === 'number') {
      const n = Number(value);
      if (
        !Number.isFinite(n) ||
        (def.type === 'int' && !Number.isInteger(n)) ||
        n < (def.min ?? -Infinity) ||
        n > (def.max ?? Infinity)
      ) {
        throw new Error(
          `${name} must be ${def.type === 'int' ? 'a whole number' : 'a number'} between ${def.min} and ${def.max}`,
        );
      }
    }
    if (name === 'endpoint') {
      /** @type {URL} */
      let url;
      try {
        url = new URL(value);
      } catch {
        throw new Error('Endpoint must be a URL, e.g. https://my-resource.openai.azure.com');
      }
      if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
        throw new Error('Endpoint must use https');
      }
    }
    if (isEnvLocked(def.env)) {
      if (value !== process.env[def.env]) {
        throw new Error(`${def.env} is set by an environment variable and can't be changed here`);
      }
      continue;
    }
    out[def.env] = value;
  }
  return out;
}

/** @param {Record<string, string>} values Env values from validateSettings. */
export const saveSettings = (values) => updateEnvFile(values);
