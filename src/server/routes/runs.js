import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT,
  UPLOADS_DIR,
  listRuns,
  getMeta,
  getRubric,
  getResults,
  getReviews,
  saveReviews,
  runDir,
} from '../../store.js';
import {
  startRun,
  rescoreRun,
  approveRubric,
  stopRun,
  resumeRun,
  isActive,
  getProgress,
  subscribe,
} from '../../pipeline.js';
import { fail, orFail, safeId, jsonBody } from '../http.js';
import { fileResponse } from './static.js';
import { toCsv } from '../csv.js';

/** @typedef {import('../../types.js').ReviewDecision} ReviewDecision */

export const DEFAULT_FOLDER = path.join(ROOT, 'resumes');
/** @type {ReviewDecision[]} */
const DECISIONS = ['yes', 'no', 'maybe'];
const MAX_NOTES = 5000;

/** @param {string} id */
async function requireRun(id) {
  const meta = await getMeta(id);
  if (!meta) {
    fail(404, 'Run not found');
  }
  return meta;
}

/** @param {any} r */
const isRubric = (r) =>
  r && Array.isArray(r.must_have) && Array.isArray(r.nice_to_have) && Array.isArray(r.dealbreakers);

// Serializes review read-modify-write so concurrent saves don't clobber each other.
let reviewLock = Promise.resolve();

export const runs = new Hono()
  .get('/', async (c) => {
    const out = [];
    for (const m of await listRuns()) {
      const r = await getResults(m.id);
      const done = r.candidates.filter((x) => x.status === 'done');
      out.push({
        ...m,
        analyzed: done.length,
        topScore: done.length ? Math.max(...done.map((x) => x.score ?? 0)) : null,
        top: done.slice(0, 3).map((x) => ({ name: x.profile?.name || x.file, score: x.score })),
        progress: getProgress(m.id),
      });
    }
    return c.json(out);
  })

  .post('/', async (c) => {
    const { jobPrompt, folder, uploadId, name } = await jsonBody(c);
    if (typeof jobPrompt !== 'string' || !jobPrompt.trim()) {
      fail(400, 'Job requirements are required');
    }
    const dir = uploadId
      ? path.join(UPLOADS_DIR, safeId(uploadId, 'upload id'))
      : path.resolve(ROOT, folder || DEFAULT_FOLDER);
    const meta = await orFail(() => startRun({ jobPrompt: jobPrompt.trim(), folder: dir, name }), 400);
    return c.json(meta, 201);
  })

  .get('/:id', async (c) => {
    const id = c.req.param('id');
    const meta = await requireRun(id);
    const [rubric, results, reviews] = await Promise.all([getRubric(id), getResults(id), getReviews(id)]);
    return c.json({ meta, rubric, results, reviews, progress: getProgress(id) });
  })

  .delete('/:id', async (c) => {
    const id = safeId(c.req.param('id'));
    if (isActive(id)) {
      fail(409, 'Run is in progress');
    }
    await rm(runDir(id), { recursive: true, force: true });
    return c.json({ ok: true });
  })

  .put('/:id/reviews/:cid', async (c) => {
    const { id, cid } = c.req.param();
    await requireRun(id);
    const { decision = null, notes = '' } = await jsonBody(c);
    if (decision !== null && !DECISIONS.includes(decision)) {
      fail(400, 'Invalid decision');
    }
    if (typeof notes !== 'string' || notes.length > MAX_NOTES) {
      fail(400, 'Invalid notes');
    }
    const task = reviewLock.then(async () => {
      const reviews = await getReviews(id);
      if (!decision && !notes.trim()) {
        delete reviews[cid];
      } else {
        reviews[cid] = { decision, notes, updatedAt: new Date().toISOString() };
      }
      await saveReviews(id, reviews);
      return reviews[cid] || null;
    });
    reviewLock = task.then(
      () => {},
      () => {},
    );
    return c.json({ review: await task });
  })

  .get('/:id/events', (c) => {
    const id = c.req.param('id');
    return streamSSE(c, async (stream) => {
      /** @param {object} data */
      const send = (data) => stream.writeSSE({ data: JSON.stringify(data) });
      const current = getProgress(id);
      if (!current) {
        return send({ stage: 'idle' });
      }
      await send(current);
      const unsub = subscribe(id, send);
      const ping = setInterval(() => stream.write(': ping\n\n'), 15000);
      await new Promise((resolve) => stream.onAbort(() => resolve(undefined)));
      clearInterval(ping);
      unsub?.();
    });
  })

  .post('/:id/stop', async (c) => c.json(await orFail(() => stopRun(c.req.param('id')))))
  .post('/:id/cancel', async (c) => c.json(await orFail(() => stopRun(c.req.param('id'), { cancel: true }))))
  .post('/:id/resume', async (c) => c.json(await orFail(() => resumeRun(c.req.param('id')))))

  .put('/:id/rubric', async (c) => {
    const rubric = await jsonBody(c);
    if (!isRubric(rubric)) {
      fail(400, 'Invalid rubric');
    }
    return c.json(await orFail(() => rescoreRun(c.req.param('id'), rubric)));
  })

  .post('/:id/rubric/approve', async (c) => {
    const rubric = await jsonBody(c);
    if (!isRubric(rubric) || !rubric.must_have.length) {
      fail(400, 'Invalid rubric');
    }
    return c.json(await orFail(() => approveRubric(c.req.param('id'), rubric)));
  })

  .get('/:id/pdf/:cid', async (c) => {
    const { id, cid } = c.req.param();
    const { candidates } = await getResults(id);
    const cand = candidates.find((x) => x.id === cid);
    if (!cand?.path) {
      fail(404, 'Not found');
    }
    return fileResponse(cand.path, { 'content-disposition': `inline; filename="${encodeURIComponent(cand.file)}"` });
  })

  .get('/:id/export.csv', async (c) => {
    const id = c.req.param('id');
    const [{ candidates }, reviews] = await Promise.all([getResults(id), getReviews(id)]);
    return c.body(toCsv(candidates, reviews), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="ranking-${id}.csv"`,
    });
  });
