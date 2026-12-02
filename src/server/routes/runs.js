import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../../env.js';
import { UPLOADS_DIR, listRuns, getMeta, getRubric, getResults, getReviews, saveReviews, runDir } from '../../store.js';
import {
  startRun,
  rescoreRun,
  approveRubric,
  addResumes,
  estimateRun,
  tokenCost,
  stopRun,
  resumeRun,
  retryFailed,
  isActive,
  getProgress,
  subscribe,
} from '../../pipeline.js';
import { fail, orFail, safeId, jsonBody } from '../http.js';
import { fileResponse } from './static.js';
import { toCsv } from '../csv.js';

/** @typedef {import('../../types.js').ReviewDecision} ReviewDecision */

export const DEFAULT_FOLDER = path.join(DATA_DIR, 'resumes');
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

/**
 * @template T
 * @param {string} id
 * @param {(reviews: import('../../types.js').Reviews) => T} change Mutates the reviews; they are saved afterwards.
 * @returns {Promise<T>}
 */
function updateReviews(id, change) {
  const task = reviewLock.then(async () => {
    const reviews = await getReviews(id);
    const out = change(reviews);
    await saveReviews(id, reviews);
    return out;
  });
  reviewLock = task.then(
    () => {},
    () => {},
  );
  return task;
}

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
      : path.resolve(DATA_DIR, folder || DEFAULT_FOLDER);
    const meta = await orFail(() => startRun({ jobPrompt: jobPrompt.trim(), folder: dir, name }), 400);
    return c.json(meta, 201);
  })

  .get('/:id', async (c) => {
    const id = c.req.param('id');
    const meta = await requireRun(id);
    const [rubric, results, reviews] = await Promise.all([getRubric(id), getResults(id), getReviews(id)]);
    const usageCost = meta.usage ? tokenCost(meta.usage.inputTokens, meta.usage.outputTokens) : null;
    return c.json({ meta, rubric, results, reviews, progress: getProgress(id), usageCost });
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
    const review = await updateReviews(id, (reviews) => {
      if (!decision && !notes.trim()) {
        delete reviews[cid];
      } else {
        reviews[cid] = { decision, notes, updatedAt: new Date().toISOString() };
      }
      return reviews[cid] || null;
    });
    return c.json({ review });
  })

  // Sets the same decision on several candidates, keeping their notes. A null decision clears it.
  .put('/:id/reviews', async (c) => {
    const id = c.req.param('id');
    await requireRun(id);
    const { ids, decision = null } = await jsonBody(c);
    if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== 'string')) {
      fail(400, 'Invalid candidate ids');
    }
    if (decision !== null && !DECISIONS.includes(decision)) {
      fail(400, 'Invalid decision');
    }
    const reviews = await updateReviews(id, (reviews) => {
      const updatedAt = new Date().toISOString();
      for (const cid of ids) {
        const notes = reviews[cid]?.notes || '';
        if (!decision && !notes.trim()) {
          delete reviews[cid];
        } else {
          reviews[cid] = { decision, notes, updatedAt };
        }
      }
      return reviews;
    });
    return c.json({ reviews });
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
  .post('/:id/retry', async (c) => c.json(await orFail(() => retryFailed(c.req.param('id')))))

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

  // Body: optional rubric to estimate a re-score with; defaults to the saved rubric.
  .post('/:id/estimate', async (c) => {
    const id = c.req.param('id');
    await requireRun(id);
    const { rubric = null } = await jsonBody(c);
    if (rubric && !isRubric(rubric)) {
      fail(400, 'Invalid rubric');
    }
    return c.json(await orFail(() => estimateRun(id, rubric)));
  })

  // Body: { uploadId } to add uploaded PDFs; without it, the run's folder is scanned for new PDFs.
  .post('/:id/files', async (c) => {
    const id = c.req.param('id');
    await requireRun(id);
    const { uploadId } = await jsonBody(c);
    const dir = uploadId ? path.join(UPLOADS_DIR, safeId(uploadId, 'upload id')) : undefined;
    return c.json(await orFail(() => addResumes(id, dir)));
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
