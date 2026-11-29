import { AsyncLocalStorage } from 'node:async_hooks';
import { AzureOpenAI } from 'openai';

// Carries the current run's AbortSignal down to every LLM call without threading it through each task.
export const llmContext = new AsyncLocalStorage();

/** @type {AzureOpenAI | undefined} */
let client;
function getClient() {
  if (!client) {
    const { AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, AZURE_OPENAI_DEPLOYMENT, AZURE_OPENAI_API_VERSION } = process.env;
    if (!AZURE_OPENAI_ENDPOINT || !AZURE_OPENAI_API_KEY || !AZURE_OPENAI_DEPLOYMENT) {
      throw new Error('Missing Azure OpenAI config. Set AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, AZURE_OPENAI_DEPLOYMENT in .env');
    }
    client = new AzureOpenAI({
      endpoint: AZURE_OPENAI_ENDPOINT,
      apiKey: AZURE_OPENAI_API_KEY,
      deployment: AZURE_OPENAI_DEPLOYMENT,
      apiVersion: AZURE_OPENAI_API_VERSION || '2024-10-21',
      maxRetries: 0,
    });
  }
  return client;
}

export const modelName = () => process.env.AZURE_OPENAI_DEPLOYMENT || 'unknown';
export const isConfigured = () =>
  Boolean(process.env.AZURE_OPENAI_ENDPOINT && process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_DEPLOYMENT);

const abortError = () => Object.assign(new Error('Run stopped'), { name: 'AbortError' });

/** @param {number} ms @param {AbortSignal | undefined} signal */
function sleep(ms, signal) {
  return new Promise((/** @type {(v?: void) => void} */ resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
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
 * server errors with backoff, and aborts with the current run (see llmContext).
 * @param {{ system: string, user: string, schemaName: string, schema: Record<string, unknown>, temperature?: number }} opts
 * @returns {Promise<any>}
 */
export async function completeJSON({ system, user, schemaName, schema, temperature }) {
  const c = getClient();
  const signal = llmContext.getStore()?.signal;
  let lastErr;
  let sendTemperature = temperature !== undefined;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (signal?.aborted) throw abortError();
    try {
      const res = await c.chat.completions.create({
        model: modelName(),
        ...(sendTemperature ? { temperature } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
      }, { signal });
      const content = res.choices[0]?.message?.content;
      if (!content) throw new Error('Empty response from model');
      return JSON.parse(content);
    } catch (/** @type {any} */ err) {
      lastErr = err;
      if (signal?.aborted) throw abortError();
      const status = err?.status;
      // Some models (e.g. reasoning models) only accept the default temperature.
      if (status === 400 && sendTemperature && /temperature/i.test(err?.message || '')) {
        sendTemperature = false;
        continue;
      }
      const retryable = !status || status === 429 || status >= 500;
      if (!retryable || err instanceof SyntaxError) throw err;
      const retryAfter = Number(err?.headers?.get?.('retry-after') ?? err?.headers?.['retry-after']);
      const delay = retryAfter > 0 ? retryAfter * 1000 : Math.min(30000, 1000 * 2 ** attempt) + Math.random() * 500;
      await sleep(delay, signal);
    }
  }
  throw lastErr;
}
