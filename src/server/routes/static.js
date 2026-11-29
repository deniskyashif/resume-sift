import { Hono } from 'hono';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { IS_COMPILED } from '../../env.js';
import { ROOT } from '../../store.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
// Compiled builds serve the UI from files embedded at build time (see scripts/build.js).
/** @type {Record<string, string> | null} */
// @ts-ignore assets.gen.js only exists in compiled builds
const EMBEDDED = IS_COMPILED ? (await import('../../assets.gen.js')).default : null;

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
};

/** @param {string} file */
const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';

/**
 * Streams a file from disk, or a plain 404 when it is missing.
 * @param {string} file
 * @param {Record<string, string>} [headers]
 */
export async function fileResponse(file, headers = {}) {
  const s = await stat(file).catch(() => null);
  if (!s?.isFile()) {
    return new Response('Not found', { status: 404 });
  }
  const body = /** @type {ReadableStream} */ (Readable.toWeb(createReadStream(file)));
  return new Response(body, {
    headers: { 'content-type': mimeOf(file), 'content-length': String(s.size), ...headers },
  });
}

// Pages are served without the .html extension: / -> index.html, /run -> run.html.
export const staticFiles = new Hono().get('*', async (c) => {
  let p = c.req.path === '/' ? '/index.html' : c.req.path;
  if (!path.extname(p)) {
    p += '.html';
  }
  p = path.posix.normalize(p);
  if (EMBEDDED) {
    const body = EMBEDDED[p];
    return body === undefined ? c.text('Not found', 404) : c.body(body, 200, { 'content-type': mimeOf(p) });
  }
  const file = path.join(PUBLIC_DIR, p);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    return c.text('Forbidden', 403);
  }
  return fileResponse(file);
});
