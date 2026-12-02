import { AsyncLocalStorage } from 'node:async_hooks';
import { AzureOpenAI, OpenAI } from 'openai';
import { DEFAULT_API_VERSION } from './settings.js';

/** @typedef {'azure' | 'openai'} Provider */

/**
 * @typedef {object} Connection
 * @property {Provider} provider
 * @property {string} endpoint For OpenAI, an optional base URL of an OpenAI-compatible server.
 * @property {string} apiKey
 * @property {string} model The Azure deployment name or the model name.
 * @property {string} [apiVersion] Azure only.
 */

export const PROVIDER_LABELS = { azure: 'Azure OpenAI', openai: 'OpenAI or compatible' };

// Carries the current run's AbortSignal, model and token usage down to every LLM call without threading them
// through each task.
/** @type {AsyncLocalStorage<{ signal?: AbortSignal, model?: string, usage?: import('./types.js').Usage }>} */
export const llmContext = new AsyncLocalStorage();

/** @param {NodeJS.ProcessEnv} [env] @returns {Provider} */
export const providerName = (env = process.env) => (env.LLM_PROVIDER === 'openai' ? 'openai' : 'azure');

/**
 * The connection details for the selected provider.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Connection}
 */
export function connection(env = process.env) {
  if (providerName(env) === 'openai') {
    return {
      provider: 'openai',
      endpoint: env.OPENAI_BASE_URL || '',
      apiKey: env.OPENAI_API_KEY || '',
      model: env.OPENAI_MODEL || '',
    };
  }
  return {
    provider: 'azure',
    // The .env template ships with a placeholder like https://<your-resource>.openai.azure.com
    endpoint: (env.AZURE_OPENAI_ENDPOINT || '').includes('<') ? '' : env.AZURE_OPENAI_ENDPOINT || '',
    apiKey: env.AZURE_OPENAI_API_KEY || '',
    model: env.AZURE_OPENAI_DEPLOYMENT || '',
    apiVersion: env.AZURE_OPENAI_API_VERSION,
  };
}

/**
 * Which connection details are missing, empty when complete. Local OpenAI-compatible servers often need no key.
 * @param {Connection} c
 */
export function missingFields(c) {
  if (c.provider === 'openai') {
    return [!c.model && 'model', !c.apiKey && !c.endpoint && 'API key'].filter(Boolean);
  }
  return [!c.endpoint && 'endpoint', !c.apiKey && 'API key', !c.model && 'deployment'].filter(Boolean);
}

export const isConfigured = () => missingFields(connection()).length === 0;

export const notConfiguredMessage = () =>
  `${PROVIDER_LABELS[providerName()]} is not configured. Open Settings to set it up.`;

/** @type {AzureOpenAI | OpenAI | undefined} */
let client;
function getClient() {
  if (!client) {
    if (!isConfigured()) {
      throw new Error(notConfiguredMessage());
    }
    client = createClient(connection());
  }
  return client;
}

// No fixed model: each request's `model` picks it, so a run keeps the model it was created with.
/** @param {Connection} c */
function createClient({ provider, endpoint, apiKey, apiVersion }) {
  if (provider === 'openai') {
    // Servers such as Ollama ignore the key, but the SDK requires one.
    return new OpenAI({
      baseURL: endpoint || 'https://api.openai.com/v1',
      apiKey: apiKey || 'not-needed',
      maxRetries: 0,
    });
  }
  // Passing the base URL rather than `endpoint` keeps the SDK from also reading OPENAI_BASE_URL, which belongs to
  // the other provider.
  return new AzureOpenAI({
    baseURL: `${endpoint.replace(/\/+$/, '')}/openai`,
    apiKey,
    apiVersion: apiVersion || DEFAULT_API_VERSION,
    maxRetries: 0,
  });
}

// Call after the connection settings change.
export function resetClient() {
  client = undefined;
}

// The current run's model, or the configured model outside a run.
export const modelName = () => llmContext.getStore()?.model || connection().model || 'unknown';

const abortError = () => Object.assign(new Error('Run stopped'), { name: 'AbortError' });

/** @param {number} ms @param {AbortSignal | undefined} signal */
function sleep(ms, signal) {
  return new Promise((/** @type {(v?: void) => void} */ resolve, reject) => {
    if (signal?.aborted) {
      return reject(abortError());
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Checks a value against the subset of JSON schema used in schemas.js. Returns the first problem, or '' when valid.
 * Not every provider enforces strict structured outputs, so responses are checked rather than trusted.
 * @param {unknown} value
 * @param {any} schema
 * @param {string} [at]
 * @returns {string}
 */
export function schemaError(value, schema, at = 'response') {
  if (schema.enum && !schema.enum.includes(value)) {
    return `${at} must be one of ${schema.enum.join(', ')}`;
  }
  switch (schema.type) {
    case 'string':
      return typeof value === 'string' ? '' : `${at} must be a string`;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? '' : `${at} must be a number`;
    case 'integer':
      return Number.isInteger(value) ? '' : `${at} must be an integer`;
    case 'boolean':
      return typeof value === 'boolean' ? '' : `${at} must be a boolean`;
    case 'array': {
      if (!Array.isArray(value)) {
        return `${at} must be an array`;
      }
      for (let i = 0; i < value.length; i++) {
        const err = schemaError(value[i], schema.items, `${at}[${i}]`);
        if (err) {
          return err;
        }
      }
      return '';
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return `${at} must be an object`;
      }
      const record = /** @type {Record<string, unknown>} */ (value);
      for (const key of schema.required || []) {
        if (!(key in record)) {
          return `${at}.${key} is missing`;
        }
      }
      for (const [key, sub] of Object.entries(schema.properties || {})) {
        if (key in record) {
          const err = schemaError(record[key], sub, `${at}.${key}`);
          if (err) {
            return err;
          }
        }
      }
      return '';
    }
    default:
      return '';
  }
}

/** A response that parsed but did not match the schema, or did not parse. Retried like a server error. */
class InvalidResponseError extends Error {}

/**
 * Calls the chat model with a strict JSON schema and returns the parsed result. Retries rate limits, server errors
 * and responses that don't match the schema with backoff, and aborts with the current run (see llmContext). `user`
 * may be a list of content parts, e.g. to send images.
 * @param {{ system: string, user: string | any[], schemaName: string, schema: Record<string, unknown>, temperature?: number }} opts
 * @returns {Promise<any>}
 */
export async function completeJSON({ system, user, schemaName, schema, temperature }) {
  const c = getClient();
  const store = llmContext.getStore();
  const signal = store?.signal;
  let lastErr;
  let sendTemperature = temperature !== undefined;
  // Some OpenAI-compatible servers only support plain JSON mode; the schema then goes in the prompt.
  let jsonSchemaMode = true;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (signal?.aborted) {
      throw abortError();
    }
    try {
      const res = await c.chat.completions.create(
        {
          model: modelName(),
          ...(sendTemperature ? { temperature } : {}),
          messages: [
            {
              role: 'system',
              content: jsonSchemaMode
                ? system
                : `${system}\n\nRespond with only a JSON object matching this JSON schema:\n${JSON.stringify(schema)}`,
            },
            { role: 'user', content: user },
          ],
          response_format: jsonSchemaMode
            ? { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } }
            : { type: 'json_object' },
        },
        { signal },
      );
      if (store?.usage && res.usage) {
        store.usage.calls++;
        store.usage.inputTokens += res.usage.prompt_tokens || 0;
        store.usage.outputTokens += res.usage.completion_tokens || 0;
      }
      const content = res.choices[0]?.message?.content;
      if (!content) {
        throw new InvalidResponseError('Empty response from model');
      }
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new InvalidResponseError('The model did not return valid JSON');
      }
      const problem = schemaError(parsed, schema);
      if (problem) {
        throw new InvalidResponseError(`The model's response did not match the expected format: ${problem}`);
      }
      return parsed;
    } catch (/** @type {any} */ err) {
      lastErr = err;
      if (signal?.aborted) {
        throw abortError();
      }
      const status = err?.status;
      const message = err?.message || '';
      // Some models (e.g. reasoning models) only accept the default temperature.
      if (status === 400 && sendTemperature && /temperature/i.test(message)) {
        sendTemperature = false;
        continue;
      }
      if (status === 400 && jsonSchemaMode && /response_format|json_schema/i.test(message)) {
        jsonSchemaMode = false;
        continue;
      }
      if (status === 404) {
        throw new Error(
          connection().provider === 'azure'
            ? `Deployment "${modelName()}" was not found on the configured Azure OpenAI endpoint. Runs keep the deployment they were created with.`
            : `Model "${modelName()}" was not found by the configured provider. Runs keep the model they were created with.`,
        );
      }
      const retryable = err instanceof InvalidResponseError || !status || status === 429 || status >= 500;
      if (!retryable) {
        throw err;
      }
      const retryAfter = Number(err?.headers?.get?.('retry-after') ?? err?.headers?.['retry-after']);
      const delay = retryAfter > 0 ? retryAfter * 1000 : Math.min(30000, 1000 * 2 ** attempt) + Math.random() * 500;
      await sleep(delay, signal);
    }
  }
  throw lastErr;
}

/**
 * Maps a failed request to plain advice, keeping the raw message as detail.
 * @param {any} err
 * @param {Provider} [provider]
 * @returns {{ error: string, detail: string }}
 */
export function describeConnectionError(err, provider = 'azure') {
  const detail = String(err?.message || err);
  const status = err?.status;
  const code = String(err?.code || err?.error?.code || err?.cause?.code || '');
  const text = `${code} ${detail} ${err?.cause?.message || ''}`;
  let error = 'The connection test failed. See the details below.';
  if (status === 401 || status === 403) {
    error =
      provider === 'azure'
        ? 'The API key was rejected. Copy it again from Keys and Endpoint.'
        : "The API key was rejected. Check it in your provider's dashboard.";
  } else if (status === 404 || /DeploymentNotFound|model_not_found/i.test(text)) {
    error =
      provider === 'azure'
        ? 'Deployment not found. Use the deployment name from Azure AI Foundry, not the model name.'
        : 'Model not found. Check the model name and, for compatible servers, the base URL (usually ending in /v1).';
  } else if (status === 429) {
    error =
      provider === 'azure'
        ? 'The endpoint is rate limiting requests. Wait a minute and try again, or raise the deployment quota.'
        : 'The provider is rate limiting requests. Wait a minute and try again, or check your plan limits.';
  } else if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed|invalid url|connection error/i.test(text)) {
    error = "Couldn't reach the endpoint. Check the URL.";
  }
  return { error, detail };
}

/**
 * Sends a tiny request with the given connection details to check they work.
 * Throws an error with a friendly message and the raw text in `detail` otherwise.
 * @param {Connection} conn
 */
export async function testConnection(conn) {
  try {
    const c = createClient(conn);
    await c.chat.completions.create(
      { model: conn.model, messages: [{ role: 'user', content: 'Reply with OK.' }] },
      { timeout: 30_000 },
    );
  } catch (err) {
    const { error, detail } = describeConnectionError(err, conn.provider);
    throw Object.assign(new Error(error), { detail });
  }
}
