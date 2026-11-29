import { IS_COMPILED } from './src/env.js';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { stat, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ROOT, UPLOADS_DIR, listRuns, getMeta, getRubric, getResults, getReviews, saveReviews, runDir } from './src/store.js';
import { startRun, rescoreRun, stopRun, resumeRun, markInterruptedRuns, isActive, getProgress, subscribe } from './src/pipeline.js';

const PORT = Number(process.env.PORT || 3000);
// Compiled builds serve the UI from files embedded at build time (see scripts/build.js).
const EMBEDDED = IS_COMPILED ? (await import('./src/assets.gen.js')).default : null;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DEFAULT_FOLDER = path.join(ROOT, 'resumes');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
};

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'content-type': isObj ? 'application/json' : 'text/plain; charset=utf-8', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}

async function readBody(req, limit = 20 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Payload too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const readJSONBody = async (req) => JSON.parse((await readBody(req)).toString('utf8') || '{}');

async function serveFile(res, file, extraHeaders = {}) {
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error();
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': s.size,
      ...extraHeaders,
    });
    createReadStream(file).pipe(res);
  } catch {
    send(res, 404, 'Not found');
  }
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
  routes.push({ method, re, keys, handler });
};

route('GET', '/api/config', async (req, res) => {
  send(res, 200, {
    defaultFolder: DEFAULT_FOLDER,
    configured: Boolean(process.env.AZURE_OPENAI_ENDPOINT && process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_DEPLOYMENT),
    model: process.env.AZURE_OPENAI_DEPLOYMENT || null,
  });
});

route('GET', '/api/runs', async (req, res) => {
  const runs = await listRuns();
  const out = [];
  for (const m of runs) {
    const r = await getResults(m.id);
    const done = r.candidates.filter((c) => c.status === 'done');
    out.push({
      ...m,
      analyzed: done.length,
      topScore: done.length ? Math.max(...done.map((c) => c.score)) : null,
      top: done.slice(0, 3).map((c) => ({ name: c.profile?.name || c.file, score: c.score })),
      progress: getProgress(m.id),
    });
  }
  send(res, 200, out);
});

route('POST', '/api/uploads', async (req, res) => {
  const uploadId = randomUUID();
  await mkdir(path.join(UPLOADS_DIR, uploadId), { recursive: true });
  send(res, 201, { uploadId });
});

route('PUT', '/api/uploads/:uploadId/:name', async (req, res, { uploadId, name }) => {
  if (!/^[\w-]+$/.test(uploadId)) return send(res, 400, { error: 'Bad upload id' });
  const fileName = path.basename(decodeURIComponent(name));
  if (!fileName.toLowerCase().endsWith('.pdf')) return send(res, 400, { error: 'Only PDF files are allowed' });
  const body = await readBody(req);
  await writeFile(path.join(UPLOADS_DIR, uploadId, fileName), body);
  send(res, 201, { ok: true });
});

route('POST', '/api/runs', async (req, res) => {
  const { jobPrompt, folder, uploadId, name } = await readJSONBody(req);
  if (!jobPrompt?.trim()) return send(res, 400, { error: 'Job requirements are required' });
  let dir;
  if (uploadId) {
    if (!/^[\w-]+$/.test(uploadId)) return send(res, 400, { error: 'Bad upload id' });
    dir = path.join(UPLOADS_DIR, uploadId);
  } else {
    dir = path.resolve(ROOT, folder || DEFAULT_FOLDER);
  }
  try {
    const meta = await startRun({ jobPrompt: jobPrompt.trim(), folder: dir, name });
    send(res, 201, meta);
  } catch (err) {
    send(res, 400, { error: String(err.message || err) });
  }
});

route('GET', '/api/runs/:id', async (req, res, { id }) => {
  const meta = await getMeta(id);
  if (!meta) return send(res, 404, { error: 'Run not found' });
  const [rubric, results, reviews] = await Promise.all([getRubric(id), getResults(id), getReviews(id)]);
  send(res, 200, { meta, rubric, results, reviews, progress: getProgress(id) });
});

const DECISIONS = ['yes', 'no', 'maybe'];
let reviewLock = Promise.resolve();
route('PUT', '/api/runs/:id/reviews/:cid', async (req, res, { id, cid }) => {
  if (!(await getMeta(id))) return send(res, 404, { error: 'Run not found' });
  const { decision = null, notes = '' } = await readJSONBody(req);
  if (decision !== null && !DECISIONS.includes(decision)) return send(res, 400, { error: 'Invalid decision' });
  if (typeof notes !== 'string' || notes.length > 5000) return send(res, 400, { error: 'Invalid notes' });
  // Serialize read-modify-write so concurrent saves don't clobber each other
  const task = reviewLock.then(async () => {
    const reviews = await getReviews(id);
    if (!decision && !notes.trim()) delete reviews[cid];
    else reviews[cid] = { decision, notes, updatedAt: new Date().toISOString() };
    await saveReviews(id, reviews);
    return reviews[cid] || null;
  });
  reviewLock = task.catch(() => {});
  send(res, 200, { review: await task });
});

route('DELETE', '/api/runs/:id', async (req, res, { id }) => {
  if (!/^[\w-]+$/.test(id)) return send(res, 400, { error: 'Bad id' });
  if (isActive(id)) return send(res, 409, { error: 'Run is in progress' });
  await rm(runDir(id), { recursive: true, force: true });
  send(res, 200, { ok: true });
});

route('GET', '/api/runs/:id/events', async (req, res, { id }) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const write = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  const current = getProgress(id);
  if (!current) {
    write({ stage: 'idle' });
    return res.end();
  }
  write(current);
  const unsub = subscribe(id, write);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(ping);
    unsub?.();
  });
});

route('POST', '/api/runs/:id/stop', async (req, res, { id }) => {
  try {
    send(res, 200, await stopRun(id));
  } catch (err) {
    send(res, 409, { error: String(err.message || err) });
  }
});

route('POST', '/api/runs/:id/cancel', async (req, res, { id }) => {
  try {
    send(res, 200, await stopRun(id, { cancel: true }));
  } catch (err) {
    send(res, 409, { error: String(err.message || err) });
  }
});

route('POST', '/api/runs/:id/resume', async (req, res, { id }) => {
  try {
    send(res, 200, await resumeRun(id));
  } catch (err) {
    send(res, 409, { error: String(err.message || err) });
  }
});

route('PUT', '/api/runs/:id/rubric', async (req, res, { id }) => {
  const rubric = await readJSONBody(req);
  const ok = rubric && Array.isArray(rubric.must_have) && Array.isArray(rubric.nice_to_have) && Array.isArray(rubric.dealbreakers);
  if (!ok) return send(res, 400, { error: 'Invalid rubric' });
  try {
    send(res, 200, await rescoreRun(id, rubric));
  } catch (err) {
    send(res, 409, { error: String(err.message || err) });
  }
});

route('GET', '/api/runs/:id/pdf/:cid', async (req, res, { id, cid }) => {
  const { candidates } = await getResults(id);
  const c = candidates.find((x) => x.id === cid);
  if (!c?.path) return send(res, 404, 'Not found');
  serveFile(res, c.path, { 'content-disposition': `inline; filename="${encodeURIComponent(c.file)}"` });
});

route('GET', '/api/runs/:id/export.csv', async (req, res, { id }) => {
  const [{ candidates }, reviews] = await Promise.all([getResults(id), getReviews(id)]);
  const header = ['rank', 'name', 'review_decision', 'review_notes', 'brief', 'score', 'fit_score', 'presentation_score', 'recommendation', 'must_have_met', 'nice_to_have_met', 'disqualified', 'years_experience', 'current_role', 'current_company', 'location', 'email', 'phone', 'fit_summary', 'strengths', 'weaknesses', 'presentation_summary', 'presentation_issues', 'resume_pages', 'file'];
  const rows = candidates.map((c) => [
    c.rank, c.profile?.name, reviews[c.id]?.decision, reviews[c.id]?.notes, c.evaluation?.brief, c.score, c.fitScore, c.presentationScore, c.evaluation?.recommendation,
    c.mustTotal != null ? `${c.mustMet}/${c.mustTotal}` : '', c.niceTotal != null ? `${c.niceMet}/${c.niceTotal}` : '',
    c.disqualified ? 'yes' : '', c.profile?.total_years_experience, c.profile?.current_role, c.profile?.current_company,
    c.profile?.location, c.profile?.email, c.profile?.phone, c.evaluation?.fit_summary ?? c.error,
    (c.evaluation?.strengths || []).join(' | '), (c.evaluation?.weaknesses || []).join(' | '),
    c.presentation?.summary, (c.presentation?.issues || []).map((i) => `[${i.severity}] ${i.issue}`).join(' | '),
    (c.resumePages || []).join(' '), c.file,
  ]);
  const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
  send(res, 200, csv, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="ranking-${id}.csv"` });
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        return await r.handler(req, res, params, url);
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (req.method !== 'GET') return send(res, 405, 'Method not allowed');
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!path.extname(p)) p += '.html';
    if (EMBEDDED) {
      const body = EMBEDDED[path.posix.normalize(p)];
      if (body === undefined) return send(res, 404, 'Not found');
      return send(res, 200, body, { 'content-type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream' });
    }
    const file = path.normalize(path.join(PUBLIC_DIR, p));
    if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
    return serveFile(res, file);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, err.status || 500, { error: String(err.message || err) });
  }
});

function openBrowser(url) {
  if (process.env.NO_BROWSER) return;
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // opening the browser is best-effort
  }
}

function listen(port, attemptsLeft = 20) {
  const onError = (err) => {
    server.off('listening', onListening);
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) return listen(port + 1, attemptsLeft - 1);
    fatal(err);
  };
  const onListening = () => {
    server.off('error', onError);
    const url = `http://localhost:${server.address().port}`;
    console.log(`ResumeSift running at ${url}`);
    console.log(`Data folder: ${ROOT}`);
    if (!process.env.AZURE_OPENAI_API_KEY) console.warn(`Warning: AZURE_OPENAI_API_KEY is not set. Edit ${path.join(ROOT, '.env')} and restart.`);
    if (IS_COMPILED) openBrowser(url);
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, '127.0.0.1');
}

// Keep the console window open so users who double-clicked the executable can read the error.
function fatal(err) {
  console.error(`\nFatal error: ${err?.message || err}`);
  if (IS_COMPILED && process.stdin.isTTY) {
    console.error('Press Enter to exit.');
    process.stdin.once('data', () => process.exit(1));
  } else process.exit(1);
}

try {
  await markInterruptedRuns();
  listen(PORT);
} catch (err) {
  fatal(err);
}
