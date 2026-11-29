import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { UPLOADS_DIR } from '../../store.js';
import { fail, safeId } from '../http.js';

const MAX_FILE_SIZE = 20 * 1024 * 1024;

export const uploads = new Hono()
  .post('/', async (c) => {
    const uploadId = randomUUID();
    await mkdir(path.join(UPLOADS_DIR, uploadId), { recursive: true });
    return c.json({ uploadId }, 201);
  })

  .put(
    '/:uploadId/:name',
    bodyLimit({ maxSize: MAX_FILE_SIZE, onError: () => fail(413, 'Payload too large') }),
    async (c) => {
      const uploadId = safeId(c.req.param('uploadId'), 'upload id');
      const fileName = path.basename(c.req.param('name'));
      if (!fileName.toLowerCase().endsWith('.pdf')) {
        fail(400, 'Only PDF files are allowed');
      }
      await writeFile(path.join(UPLOADS_DIR, uploadId, fileName), Buffer.from(await c.req.arrayBuffer()));
      return c.json({ ok: true }, 201);
    },
  );
