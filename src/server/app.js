import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { isConfigured } from '../azure.js';
import { errorMessage } from './http.js';
import { runs, DEFAULT_FOLDER } from './routes/runs.js';
import { browse } from './routes/browse.js';
import { uploads } from './routes/uploads.js';
import { settings } from './routes/settings.js';
import { staticFiles } from './routes/static.js';

const api = new Hono()
  .get('/config', (c) =>
    c.json({
      defaultFolder: DEFAULT_FOLDER,
      configured: isConfigured(),
      model: process.env.AZURE_OPENAI_DEPLOYMENT || null,
    }),
  )
  .route('/runs', runs)
  .route('/browse', browse)
  .route('/uploads', uploads)
  .route('/settings', settings)
  .all('*', (c) => c.json({ error: 'Not found' }, 404));

export const app = new Hono()
  .route('/api', api)
  .on(['POST', 'PUT', 'DELETE', 'PATCH'], '*', (c) => c.text('Method not allowed', 405))
  .route('/', staticFiles)
  .onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ error: err.message }, err.status);
    }
    console.error(err);
    return c.json({ error: errorMessage(err) }, 500);
  });
