import { AsyncLocalStorage } from 'node:async_hooks';
import { AzureOpenAI } from 'openai';
import { DEFAULT_API_VERSION } from './settings.js';

// Carries the current run's AbortSignal, model and token usage down to every LLM call without threading them
// through each task.
/** @type {AsyncLocalStorage<{ signal?: AbortSignal, model?: string, usage?: import('./types.js').Usage }>} */
export const llmContext = new AsyncLocalStorage();

/** @type {AzureOpenAI | undefined} */
let client;
function getClient() {
  if (!client) {
    if (!isConfigured()) {
      throw new Error('Azure OpenAI is not configured. Open Settings to add your endpoint, API key and deployment.');
    }
    client = createClient({
      endpoint: /** @type {string} */ (process.env.AZURE_OPENAI_ENDPOINT),
      apiKey: /** @type {string} */ (process.env.AZURE_OPENAI_API_KEY),
      apiVersion: process.env.AZURE_OPENAI_API_VERSION,
    });
  }
  return client;
}

// No fixed deployment: each request's `model` picks it, so a run keeps the deployment it was created with.
/** @param {{ endpoint: string, apiKey: string, apiVersion?: string }} opts */
const createClient = ({ endpoint, apiKey, apiVersion }) =>
  new AzureOpenAI({ endpoint, apiKey, apiVersion: apiVersion || DEFAULT_API_VERSION, maxRetries: 0 });

// Call after the connection settings change.
export function resetClient() {
  client = undefined;
}

// The current run's model, or the configured deployment outside a run.
export const modelName = () => llmContext.getStore()?.model || process.env.AZURE_OPENAI_DEPLOYMENT || 'unknown';
export const isConfigured = () =>
  Boolean(
    process.env.AZURE_OPENAI_ENDPOINT &&
    !process.env.AZURE_OPENAI_ENDPOINT.includes('<') &&
    process.env.AZURE_OPENAI_API_KEY &&
    process.env.AZURE_OPENAI_DEPLOYMENT,
  );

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
 * Calls the chat model with a strict JSON schema and returns the parsed result. Retries rate limits and
 * server errors with backoff, and aborts with the current run (see llmContext). `user` may be a list of
 * content parts, e.g. to send images.
 * @param {{ system: string, user: string | any[], schemaName: string, schema: Record<string, unknown>, temperature?: number }} opts
 * @returns {Promise<any>}
 */
export async function completeJSON({ system, user, schemaName, schema, temperature }) {
  const c = getClient();
  const store = llmContext.getStore();
  const signal = store?.signal;
  let lastErr;
  let sendTemperature = temperature !== undefined;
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
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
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
        throw new Error('Empty response from model');
      }
      return JSON.parse(content);
    } catch (/** @type {any} */ err) {
      lastErr = err;
      if (signal?.aborted) {
        throw abortError();
      }
      const status = err?.status;
      // Some models (e.g. reasoning models) only accept the default temperature.
      if (status === 400 && sendTemperature && /temperature/i.test(err?.message || '')) {
        sendTemperature = false;
        continue;
      }
      if (status === 404) {
        throw new Error(
          `Deployment "${modelName()}" was not found on the configured Azure OpenAI endpoint. Runs keep the deployment they were created with.`,
        );
      }
      const retryable = !status || status === 429 || status >= 500;
      if (!retryable || err instanceof SyntaxError) {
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
 * Maps a failed Azure OpenAI request to plain advice, keeping the raw message as detail.
 * @param {any} err
 * @returns {{ error: string, detail: string }}
 */
export function describeConnectionError(err) {
  const detail = String(err?.message || err);
  const status = err?.status;
  const code = String(err?.code || err?.error?.code || err?.cause?.code || '');
  const text = `${code} ${detail} ${err?.cause?.message || ''}`;
  let error = 'The connection test failed. See the details below.';
  if (status === 401 || status === 403) {
    error = 'The API key was rejected. Copy it again from Keys and Endpoint.';
  } else if (status === 404 || /DeploymentNotFound/i.test(text)) {
    error = 'Deployment not found. Use the deployment name from Azure AI Foundry, not the model name.';
  } else if (status === 429) {
    error = 'The endpoint is rate limiting requests. Wait a minute and try again, or raise the deployment quota.';
  } else if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed|invalid url|connection error/i.test(text)) {
    error = "Couldn't reach the endpoint. Check the URL.";
  }
  return { error, detail };
}

/**
 * Sends a tiny request with the given connection details to check they work.
 * Throws an error with a friendly message and the raw text in `detail` otherwise.
 * @param {{ endpoint: string, apiKey: string, deployment: string, apiVersion?: string }} opts
 */
export async function testConnection({ endpoint, apiKey, deployment, apiVersion }) {
  try {
    const c = createClient({ endpoint, apiKey, apiVersion });
    await c.chat.completions.create(
      { model: deployment, messages: [{ role: 'user', content: 'Reply with OK.' }] },
      { timeout: 30_000 },
    );
  } catch (err) {
    const { error, detail } = describeConnectionError(err);
    throw Object.assign(new Error(error), { detail });
  }
}
