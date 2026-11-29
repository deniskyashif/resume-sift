import { EventEmitter } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pdfToText } from './pdf.js';
import { buildRubric, extractProfile, evaluateCandidate, assessPresentation, rerankTop } from './llm-tasks.js';
import { computeScore, capRecommendation, rankCandidates } from './score.js';
import {
  concurrency,
  presentationWeight,
  rerankTop as currentRerankTop,
  DEFAULT_PRESENTATION_WEIGHT,
  DEFAULT_RERANK_TOP,
} from './settings.js';
import { modelName, isConfigured, llmContext } from './azure.js';
import { sha, cached, saveMeta, saveRubric, saveResults, getMeta, getRubric, getResults, listRuns } from './store.js';

/** @typedef {import('./types.js').RunMeta} RunMeta */
/** @typedef {import('./types.js').Rubric} Rubric */
/** @typedef {import('./types.js').Candidate} Candidate */
/** @typedef {import('./types.js').DoneCandidate} DoneCandidate */
/** @typedef {import('./types.js').Progress} Progress */
/** @typedef {{ emitter: EventEmitter, progress: Progress, controller: AbortController, cancel?: boolean }} ActiveRun */
/** @typedef {{ files: string[], rubric?: Rubric | null, prior?: Candidate[], message: string }} LaunchOptions */

// A file that has failed this many times is skipped on resume.
const MAX_ATTEMPTS = 2;
// Bump to invalidate cached extraction / evaluation / presentation results when their logic changes.
const TEXT_VERSION = 2;
const EVAL_VERSION = 3;
const PRESENTATION_VERSION = 1;

/** @type {Map<string, ActiveRun>} */
const active = new Map();
const FINISHED = ['done', 'error', 'stopped', 'cancelled', 'review'];

/** @param {string} id */
export function getProgress(id) {
  return active.get(id)?.progress ?? null;
}
/**
 * @param {string} id
 * @param {(p: Progress) => void} fn
 * @returns {(() => void) | null} Unsubscribe, or null when the run is not active.
 */
export function subscribe(id, fn) {
  const a = active.get(id);
  if (!a) {
    return null;
  }
  a.emitter.on('progress', fn);
  return () => a.emitter.off('progress', fn);
}
export const anyActive = () => [...active.keys()].some((id) => isActive(id));

/** @param {string} id */
export const isActive = (id) => {
  const a = active.get(id);
  return !!a && !FINISHED.includes(a.progress.stage);
};

/**
 * Runs fn over items with at most `limit` in flight, stopping early when aborted.
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {AbortSignal} signal
 * @param {(item: T, index: number) => Promise<void>} fn
 */
async function pool(items, limit, signal, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !signal.aborted) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

function newRunId() {
  const d = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `${d}-${Math.random().toString(36).slice(2, 6)}`;
}

/** @param {string} folder */
export async function listPdfs(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
    .map((e) => path.join(folder, e.name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** @param {string} id @param {Partial<Progress>} patch */
function emit(id, patch) {
  const a = active.get(id);
  if (!a) {
    return;
  }
  Object.assign(a.progress, patch);
  a.emitter.emit('progress', { ...a.progress });
}

/**
 * @param {string} file
 * @param {Rubric} rubric
 * @param {string} rubricKey
 * @param {string} guidelines
 * @param {number} [weight] The run's presentation weight.
 * @returns {Promise<Candidate>}
 */
export async function processFile(file, rubric, rubricKey, guidelines, weight = presentationWeight()) {
  const buf = await readFile(file);
  const fileHash = sha(buf);
  const fileName = path.basename(file);
  const base = { id: fileHash, file: fileName, path: file };
  const doc = await cached(`text-v${TEXT_VERSION}`, fileHash, () => pdfToText(file));
  const { text, coverLetter, pages, resumePages, coverLetterPages, segmentation, coverLetterIsResume, layout } = doc;
  const docInfo = { pages, resumePages, coverLetterPages, segmentation, coverLetterIsResume, layout };
  if (text.length < 200) {
    const error = /could not be included/i.test(text)
      ? 'Resume attachment was not included in the application export'
      : 'Could not extract resume text (scanned or empty PDF?)';
    return { ...base, ...docInfo, status: 'error', error };
  }
  const model = modelName();
  const textHash = sha(text);
  const profile = await cached('profile', sha(`${textHash}|${model}`), () => extractProfile(text));
  const [rawEvaluation, presentation] = await Promise.all([
    cached(
      'eval',
      sha(`${textHash}|${sha(coverLetter)}|${rubricKey}|${sha(guidelines || '')}|${EVAL_VERSION}|${model}`),
      () => evaluateCandidate({ rubric, profile, resumeText: text, coverLetterText: coverLetter, guidelines }),
    ),
    cached('presentation', sha(`${textHash}|${sha(coverLetter)}|${PRESENTATION_VERSION}|${model}`), () =>
      assessPresentation({
        resumeText: text,
        layout,
        years: profile.total_years_experience,
        coverLetterText: coverLetter,
      }),
    ),
  ]);
  const evaluation = {
    ...rawEvaluation,
    llm_recommendation: rawEvaluation.recommendation,
    recommendation: capRecommendation(rubric, rawEvaluation),
  };
  return {
    ...base,
    ...docInfo,
    status: 'done',
    rubricKey,
    profile,
    evaluation,
    presentation,
    ...computeScore(rubric, evaluation, presentation, weight),
  };
}

// Registers the run as active and executes it in the background.
/** @param {string} id @param {RunMeta} meta @param {LaunchOptions} opts */
function launch(id, meta, opts) {
  const controller = new AbortController();
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);
  /** @type {Progress} */
  const progress = {
    stage: opts.rubric ? 'analyze' : 'rubric',
    done: 0,
    failed: 0,
    total: opts.files.length,
    message: opts.message,
  };
  active.set(id, { emitter, progress, controller });
  // A run keeps the model it was created with, whatever the current settings say.
  llmContext
    .run({ signal: controller.signal, model: meta.model }, () => execute(id, meta, opts, controller.signal))
    .catch(async (err) => {
      if (controller.signal.aborted) {
        return markStopped(id, meta);
      }
      console.error(`[run ${id}]`, err);
      meta.status = 'error';
      meta.error = String(err?.message || err);
      await saveMeta(id, meta);
      emit(id, { stage: 'error', message: meta.error });
    })
    .finally(() => {
      const entry = active.get(id);
      setTimeout(() => active.get(id) === entry && active.delete(id), 60_000);
    });
}

/** @param {string} id @param {RunMeta} meta */
async function markStopped(id, meta) {
  const cancelled = active.get(id)?.cancel;
  meta.status = cancelled ? 'cancelled' : 'stopped';
  meta[cancelled ? 'cancelledAt' : 'stoppedAt'] = new Date().toISOString();
  await saveMeta(id, meta);
  emit(id, { stage: meta.status, message: cancelled ? 'Cancelled' : 'Paused' });
}

// Shared by start, resume and re-score. `prior` holds candidates from an earlier (partial) pass:
// done ones scored with the current rubric are kept, errors past MAX_ATTEMPTS are kept as skipped,
// everything else is (re)processed. Cache hits make reprocessing cheap.
/**
 * @param {string} id
 * @param {RunMeta} meta
 * @param {LaunchOptions} opts
 * @param {AbortSignal} signal
 */
async function execute(id, meta, { files, rubric, prior = [] }, signal) {
  if (!rubric) {
    rubric = await buildRubric(meta.jobPrompt);
    await saveRubric(id, rubric);
    meta.title = rubric.title;
    // Evaluation never starts on a generated rubric: the user reviews and approves it first.
    meta.status = 'review';
    await saveMeta(id, meta);
    emit(id, { stage: 'review', message: 'Rubric ready for review' });
    return;
  }
  const rubricKey = sha(JSON.stringify(rubric));
  const priorByPath = new Map(prior.map((c) => [c.path, c]));
  /** @type {Candidate[]} */
  const candidates = [];
  /** @type {string[]} */
  const todo = [];
  for (const file of files) {
    const p = priorByPath.get(file);
    const keep =
      p &&
      ((p.status === 'done' && p.rubricKey === rubricKey) ||
        (p.status === 'error' && (p.attempts || 0) >= MAX_ATTEMPTS));
    if (keep) {
      candidates.push(p);
    } else {
      todo.push(file);
    }
  }
  let failed = candidates.filter((c) => c.status !== 'done').length;
  emit(id, {
    stage: 'analyze',
    done: candidates.length,
    failed,
    total: files.length,
    message: todo.length ? 'Analyzing resumes…' : 'Nothing left to analyze',
  });

  let lastSave = 0;
  /** @param {boolean} force */
  const persist = async (force) => {
    if (!force && Date.now() - lastSave < 2000) {
      return;
    }
    lastSave = Date.now();
    // Keep untouched prior candidates in the partial file so a stop never loses earlier results.
    // Results scored with a different rubric are stale and dropped.
    const seen = new Set(candidates.map((c) => c.path));
    const rest = prior.filter(
      (c) => !seen.has(c.path) && files.includes(c.path) && (c.status !== 'done' || c.rubricKey === rubricKey),
    );
    await saveResults(id, { candidates: rankCandidates([...candidates, ...rest]), partial: true });
  };

  const weight = meta.presentationWeight ?? DEFAULT_PRESENTATION_WEIGHT;
  await pool(todo, concurrency(), signal, async (file) => {
    /** @type {Candidate} */
    let c;
    try {
      c = await processFile(file, rubric, rubricKey, meta.jobPrompt, weight);
    } catch (err) {
      if (signal.aborted) {
        return;
      } // half-done file: drop it, it will be picked up on resume
      c = {
        id: sha(file),
        file: path.basename(file),
        path: file,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (c.status !== 'done') {
      c.attempts = (priorByPath.get(file)?.attempts || 0) + 1;
      failed++;
    }
    candidates.push(c);
    emit(id, { done: candidates.length, failed, message: `Analyzed ${c.file}` });
    await persist(false);
  });

  if (signal.aborted) {
    await persist(true);
    return markStopped(id, meta);
  }

  await finalize(id, /** @type {Rubric} */ (rubric), candidates, meta.rerankTop ?? DEFAULT_RERANK_TOP, signal);
  if (signal.aborted) {
    return markStopped(id, meta);
  }
  meta.status = 'done';
  meta.error = null;
  meta.finishedAt = new Date().toISOString();
  await saveMeta(id, meta);
  emit(id, { stage: 'done', message: 'Analysis complete' });
}

/**
 * Re-ranks the shortlist side by side and saves the final results.
 * @param {string} id
 * @param {Rubric} rubric
 * @param {Candidate[]} candidates
 * @param {number} top
 * @param {AbortSignal} signal
 */
async function finalize(id, rubric, candidates, top, signal) {
  emit(id, { stage: 'rerank', message: 'Comparing top candidates…' });
  try {
    await rerankShortlist(rubric, candidates, top);
  } catch (err) {
    if (signal.aborted) {
      await saveResults(id, { candidates: rankCandidates(candidates), partial: true });
      return;
    }
    console.error(`[run ${id}] rerank failed`, err);
  }
  await saveResults(id, { candidates: rankCandidates(candidates), partial: false });
}

/**
 * Asks the model to order the top `top` qualified candidates not recommended "no" and stores the order as llmRank.
 * On failure the candidates are left without llmRank and the error is rethrown.
 * @param {Rubric} rubric
 * @param {Candidate[]} candidates
 * @param {number} [top]
 */
export async function rerankShortlist(rubric, candidates, top = currentRerankTop()) {
  for (const c of candidates) {
    delete c.llmRank;
    delete c.rerankRationale;
  }
  const shortlist = /** @type {DoneCandidate[]} */ (
    candidates.filter((c) => c.status === 'done' && !c.disqualified && c.evaluation.recommendation !== 'no')
  )
    .sort((a, b) => b.score - a.score)
    .slice(0, top);
  if (shortlist.length < 2) {
    return;
  }
  const { ranking } = await rerankTop({ rubric, candidates: shortlist });
  const byId = new Map(shortlist.map((c) => [c.id, c]));
  let pos = 1;
  for (const r of ranking) {
    const c = byId.get(r.id);
    if (c && c.llmRank === undefined) {
      c.llmRank = pos++;
      c.rerankRationale = r.rationale;
    }
  }
  for (const c of shortlist) {
    if (c.llmRank === undefined) {
      c.llmRank = pos++;
    }
  }
}

/** @param {{ jobPrompt: string, folder: string, name?: string }} input */
export async function startRun({ jobPrompt, folder, name }) {
  if (!isConfigured()) {
    throw new Error('Azure OpenAI is not configured. Open Settings to set it up.');
  }
  const files = await listPdfs(folder);
  if (!files.length) {
    throw new Error(`No PDF files found in ${folder}`);
  }
  const id = newRunId();
  /** @type {RunMeta} */
  const meta = {
    id,
    name: name || '',
    title: '',
    jobPrompt,
    folder,
    model: modelName(),
    presentationWeight: presentationWeight(),
    rerankTop: currentRerankTop(),
    createdAt: new Date().toISOString(),
    status: 'running',
    total: files.length,
    files,
    error: null,
  };
  await saveMeta(id, meta);
  launch(id, meta, { files, message: 'Building evaluation rubric…' });
  return meta;
}

// Every file the run covers: the original list, anything already analyzed, and the folder's current PDFs.
/** @param {RunMeta} meta @param {Candidate[]} prior */
async function runFiles(meta, prior) {
  const known = [...(meta.files || []), ...prior.map((c) => c.path).filter(Boolean)];
  /** @type {string[]} */
  let inFolder = [];
  try {
    inFolder = await listPdfs(meta.folder);
  } catch {
    // Folder is gone; use what we know about.
  }
  return [...new Set([...known, ...inFolder])];
}

/** @param {string} id */
export async function stopRun(id, { cancel = false } = {}) {
  const a = active.get(id);
  if (!a || FINISHED.includes(a.progress.stage)) {
    // A paused run can be cancelled directly.
    const meta = cancel ? await getMeta(id) : null;
    if (meta?.status !== 'stopped' && meta?.status !== 'review') {
      throw new Error('Run is not in progress');
    }
    meta.status = 'cancelled';
    meta.cancelledAt = new Date().toISOString();
    delete meta.rubricChanged;
    await saveMeta(id, meta);
    return { ok: true };
  }
  a.cancel = cancel;
  a.controller.abort();
  emit(id, { message: cancel ? 'Cancelling…' : 'Pausing…' });
  return { ok: true };
}

/** @param {string} id */
export async function resumeRun(id) {
  if (isActive(id)) {
    throw new Error('Run is already in progress');
  }
  if (!isConfigured()) {
    throw new Error('Azure OpenAI is not configured. Open Settings to set it up.');
  }
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  if (meta.status === 'done') {
    throw new Error('Run is already complete');
  }
  if (meta.status === 'cancelled') {
    throw new Error('Run was cancelled');
  }
  if (meta.status === 'review') {
    throw new Error('Approve the rubric to start the evaluation');
  }
  const [rubric, results] = await Promise.all([getRubric(id), getResults(id)]);
  const prior = results.candidates;
  const files = await runFiles(meta, prior);
  if (!files.length) {
    throw new Error('No files to process');
  }
  meta.files = files;
  meta.status = 'running';
  meta.error = null;
  meta.total = files.length;
  delete meta.interrupted;
  const restart = meta.rubricChanged;
  delete meta.rubricChanged;
  await saveMeta(id, meta);
  launch(id, meta, {
    files,
    rubric,
    prior,
    message: restart ? 'Re-evaluating all candidates with the updated rubric…' : 'Resuming…',
  });
  return meta;
}

// Starts the evaluation of a run whose generated rubric is awaiting review, using the (possibly edited) rubric.
/** @param {string} id @param {Rubric} rubric */
export async function approveRubric(id, rubric) {
  if (isActive(id)) {
    throw new Error('Run is already in progress');
  }
  if (!isConfigured()) {
    throw new Error('Azure OpenAI is not configured. Open Settings to set it up.');
  }
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  if (meta.status !== 'review') {
    throw new Error('Rubric is not awaiting review');
  }
  const files = await runFiles(meta, []);
  if (!files.length) {
    throw new Error('No files to process');
  }
  await saveRubric(id, rubric);
  meta.title = rubric.title;
  meta.files = files;
  meta.total = files.length;
  meta.status = 'running';
  meta.error = null;
  meta.rubricApprovedAt = new Date().toISOString();
  await saveMeta(id, meta);
  launch(id, meta, { files, rubric, message: 'Analyzing resumes…' });
  return meta;
}

// Re-score an existing run after the rubric is edited. Profiles are reused from cache.
// A paused run stays paused: the new rubric applies when it is restarted, from the beginning.
/** @param {string} id @param {Rubric} rubric */
export async function rescoreRun(id, rubric) {
  if (isActive(id)) {
    throw new Error('Run is still in progress');
  }
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  if (meta.status === 'review') {
    throw new Error('Approve the rubric to start the evaluation');
  }
  const old = await getResults(id);
  const files = await runFiles(meta, old.candidates);
  if (!files.length) {
    throw new Error('No files to process');
  }
  await saveRubric(id, rubric);
  meta.title = rubric.title;
  meta.files = files;
  meta.total = files.length;
  // Old scores no longer apply and failed files get a fresh set of attempts.
  const errors = old.candidates.filter((c) => c.status !== 'done').map((c) => ({ ...c, attempts: 0 }));
  if (meta.status === 'stopped') {
    // Drop the stale scores now; the run stays paused until it is restarted.
    meta.rubricChanged = true;
    await saveResults(id, { candidates: rankCandidates(errors), partial: true });
    await saveMeta(id, meta);
    return meta;
  }
  meta.status = 'running';
  meta.error = null;
  delete meta.interrupted;
  await saveMeta(id, meta);
  launch(id, meta, { files, rubric, prior: errors, message: 'Re-scoring with updated rubric…' });
  return meta;
}

// Runs left as "running" by a previous server process can no longer progress: mark them resumable.
export async function markInterruptedRuns() {
  for (const meta of await listRuns()) {
    if (meta.status !== 'running' || isActive(meta.id)) {
      continue;
    }
    meta.status = 'stopped';
    meta.interrupted = true;
    await saveMeta(meta.id, meta);
  }
}

export { getRubric };
