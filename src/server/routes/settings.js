import { Hono } from 'hono';
import { readSettings, validateSettings, saveSettings } from '../../settings.js';
import { resetClient, testConnection } from '../../azure.js';
import { anyActive } from '../../pipeline.js';
import { fail, jsonBody, errorMessage } from '../http.js';

/** @param {unknown} body */
function validated(body) {
  try {
    return validateSettings(/** @type {Record<string, unknown>} */ (body && typeof body === 'object' ? body : {}));
  } catch (err) {
    fail(400, errorMessage(err));
  }
}

export const settings = new Hono()
  .get('/', (c) => c.json(readSettings()))

  .put('/', async (c) => {
    if (anyActive()) {
      fail(409, 'Settings can be changed once the running analysis finishes or is paused');
    }
    await saveSettings(validated(await jsonBody(c)));
    resetClient();
    return c.json(readSettings());
  })

  // Checks connection details without saving them. A blank API key means the saved one.
  .post('/test', async (c) => {
    const env = { ...process.env, ...validated(await jsonBody(c)) };
    const { AZURE_OPENAI_ENDPOINT: endpoint, AZURE_OPENAI_API_KEY: apiKey, AZURE_OPENAI_DEPLOYMENT: deployment } = env;
    if (!endpoint || !apiKey || !deployment) {
      fail(400, 'Endpoint, API key and deployment are required');
    }
    try {
      await testConnection({ endpoint, apiKey, deployment, apiVersion: env.AZURE_OPENAI_API_VERSION });
    } catch (/** @type {any} */ err) {
      return c.json({ error: errorMessage(err), detail: String(err?.detail || '') }, 400);
    }
    return c.json({ ok: true });
  });
