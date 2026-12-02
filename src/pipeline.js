import { EventEmitter } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pdfToText, pageImages, joinPages, sameDocument } from './pdf.js';
import {
  buildRubric,
  extractProfile,
  evaluateCandidate,
  assessPresentation,
  breakTie,
  ocrPage,
  promptOverhead,
} from './llm-tasks.js';
import { computeScore, capRecommendation, rankCandidates, tieGroups, MAX_TIE_GROUP } from './score.js';
import {
  concurrency,
  presentationWeight,
  tieMargin as currentTieMargin,
  prices,
  DEFAULT_PRESENTATION_WEIGHT,
  DEFAULT_TIE_MARGIN,
} from './settings.js';
import { modelName, isConfigured, llmContext, notConfiguredMessage, providerName, PROVIDER_LABELS } from './llm.js';
import {
  sha,
  cached,
  readCached,
  hasCached,
  saveMeta,
  saveRubric,
  saveResults,
  getMeta,
  getRubric,
  getResults,
  listRuns,
} from './store.js';

/** @typedef {import('./types.js').RunMeta} RunMeta */
/** @typedef {import('./types.js').Rubric} Rubric */
/** @typedef {import('./types.js').Candidate} Candidate */
/** @typedef {import('./types.js').DoneCandidate} DoneCandidate */
/** @typedef {import('./types.js').Progress} Progress */
/** @typedef {import('./types.js').Estimate} Estimate */
/** @typedef {{ emitter: EventEmitter, progress: Progress, controller: AbortController, cancel?: boolean }} ActiveRun */
/** @typedef {{ files: string[], rubric?: Rubric | null, prior?: Candidate[], message: string }} LaunchOptions */
/** @typedef {Awaited<ReturnType<typeof pdfToText>>} PdfDoc */

// A file that has failed this many times is skipped on resume.
const MAX_ATTEMPTS = 2;
// Bump to invalidate cached extraction / evaluation / presentation results when their logic changes.
const TEXT_VERSION = 3;
const EVAL_VERSION = 3;
const PRESENTATION_VERSION = 1;
const OCR_VERSION = 1;
const TIEBREAK_VERSION = 1;
// Resumes with less text than this can't be assessed.
const MIN_TEXT_CHARS = 200;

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
 * Cache keys of the per-resume model calls. Shared by processing and cost estimates so they agree.
 * @param {{ text: string, coverLetter: string, rubricKey: string, guidelines: string, model: string }} input
 */
function cacheKeys({ text, coverLetter, rubricKey, guidelines, model }) {
  const textHash = sha(text);
  return {
    profile: sha(`${textHash}|${model}`),
    eval: sha(`${textHash}|${sha(coverLetter)}|${rubricKey}|${sha(guidelines || '')}|${EVAL_VERSION}|${model}`),
    presentation: sha(`${textHash}|${sha(coverLetter)}|${PRESENTATION_VERSION}|${model}`),
  };
}

/** @param {string} fileHash @param {number[]} pages @param {string} model */
const ocrKey = (fileHash, pages, model) => sha(`${fileHash}|${pages.join(',')}|${OCR_VERSION}|${model}`);

/** @param {string} file @param {number[]} pageNumbers @returns {Promise<{ pages: { n: number, text: string }[] }>} */
async function readScannedPages(file, pageNumbers) {
  const images = await pageImages(file, pageNumbers);
  return { pages: await Promise.all(images.map(async ({ n, png }) => ({ n, text: await ocrPage(png) }))) };
}

/**
 * The document's resume and cover-letter text, with scanned pages replaced by their OCR text. OCR runs only when
 * `runOcr` is set; otherwise only cached OCR results are used and `needsOcr` reports the pages still to read.
 * @param {string} file
 * @param {string} fileHash
 * @param {PdfDoc} doc
 * @param {string} model
 * @param {boolean} runOcr
 */
async function documentText(file, fileHash, doc, model, runOcr) {
  let { text, coverLetter, coverLetterIsResume, layout } = doc;
  const scanned = doc.scannedPages || [];
  /** @type {number[]} */
  let ocrPages = [];
  if (!scanned.length) {
    return { text, coverLetter, coverLetterIsResume, layout, ocrPages, needsOcr: 0 };
  }
  const key = ocrKey(fileHash, scanned, model);
  const ocr = runOcr ? await cached('ocr', key, () => readScannedPages(file, scanned)) : await readCached('ocr', key);
  if (!ocr) {
    return { text, coverLetter, coverLetterIsResume, layout, ocrPages, needsOcr: scanned.length };
  }
  const texts = { ...doc.pageTexts };
  for (const p of ocr.pages) {
    if (p.text.trim()) {
      texts[p.n] = p.text;
      ocrPages.push(p.n);
    }
  }
  if (ocrPages.length) {
    text = joinPages(texts, doc.resumePages);
    coverLetter = coverLetterIsResume ? '' : joinPages(texts, doc.coverLetterPages);
    if (coverLetter && sameDocument(coverLetter, text)) {
      coverLetter = '';
      coverLetterIsResume = true;
    }
    // Layout measurements come from the PDF's text positions, which a scanned page doesn't have.
    if (doc.resumePages.some((n) => ocrPages.includes(n))) {
      layout = null;
    }
  }
  return { text, coverLetter, coverLetterIsResume, layout, ocrPages, needsOcr: 0 };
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
  const model = modelName();
  const { text, coverLetter, coverLetterIsResume, layout, ocrPages } = await documentText(
    file,
    fileHash,
    doc,
    model,
    true,
  );
  const { pages, resumePages, coverLetterPages, segmentation } = doc;
  const docInfo = { pages, resumePages, coverLetterPages, segmentation, coverLetterIsResume, layout, ocrPages };
  if (text.length < MIN_TEXT_CHARS) {
    let error = 'Could not extract resume text (empty PDF?)';
    if (/could not be included/i.test(text)) {
      error = 'Resume attachment was not included in the application export';
    } else if (doc.scannedPages?.length) {
      error = 'Could not read text from the scanned resume';
    }
    return { ...base, ...docInfo, status: 'error', error };
  }
  const keys = cacheKeys({ text, coverLetter, rubricKey, guidelines, model });
  const profile = await cached('profile', keys.profile, () => extractProfile(text));
  const [rawEvaluation, presentation] = await Promise.all([
    cached('eval', keys.eval, () =>
      evaluateCandidate({ rubric, profile, resumeText: text, coverLetterText: coverLetter, guidelines }),
    ),
    cached('presentation', keys.presentation, () =>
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
  // Totals are updated in place by every model call and saved with the meta.
  meta.usage ??= { calls: 0, inputTokens: 0, outputTokens: 0 };
  // A run keeps the model it was created with, whatever the current settings say.
  llmContext
    .run({ signal: controller.signal, model: meta.model, usage: meta.usage }, () =>
      execute(id, meta, opts, controller.signal),
    )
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

  await finalize(id, /** @type {Rubric} */ (rubric), candidates, meta.tieMargin ?? DEFAULT_TIE_MARGIN, signal);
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
 * Breaks ties between candidates with close scores and saves the final results.
 * @param {string} id
 * @param {Rubric} rubric
 * @param {Candidate[]} candidates
 * @param {number} margin
 * @param {AbortSignal} signal
 */
async function finalize(id, rubric, candidates, margin, signal) {
  emit(id, { stage: 'rerank', message: 'Comparing candidates with close scores…' });
  try {
    await breakTies(rubric, candidates, margin);
  } catch (err) {
    if (signal.aborted) {
      await saveResults(id, { candidates: rankCandidates(candidates), partial: true });
      return;
    }
    console.error(`[run ${id}] tie-break failed`, err);
  }
  await saveResults(id, { candidates: rankCandidates(candidates), partial: false });
}

/**
 * Asks the model to order each group of qualified candidates (not rated "no") whose scores are within `margin`
 * points, and stores the result as `tieBreak`. A group that fails keeps its score order.
 * @param {Rubric} rubric
 * @param {Candidate[]} candidates
 * @param {number} [margin]
 */
export async function breakTies(rubric, candidates, margin = currentTieMargin()) {
  for (const c of candidates) {
    delete c.tieBreak;
    delete c.llmRank;
    delete c.rerankRationale;
  }
  const groups = tieGroups(candidates, margin, MAX_TIE_GROUP);
  const signal = llmContext.getStore()?.signal ?? new AbortController().signal;
  const model = modelName();
  const rubricHash = sha(JSON.stringify(rubric));
  await pool(groups, concurrency(), signal, async (group, index) => {
    const members = /** @type {DoneCandidate[]} */ (group);
    // Sorting by id (a content hash) hides the score order from the model and keeps the cache key stable.
    const shuffled = [...members].sort((a, b) => a.id.localeCompare(b.id));
    const key = sha(
      [
        rubricHash,
        ...shuffled.map((c) => `${c.id}:${sha(JSON.stringify(c.evaluation))}:${c.presentationScore}`),
        margin,
        TIEBREAK_VERSION,
        model,
      ].join('|'),
    );
    /** @type {{ id: string, rationale: string }[]} */
    let ranking = [];
    try {
      ({ ranking } = await cached('tiebreak', key, () => breakTie({ rubric, candidates: shuffled, margin })));
    } catch (err) {
      if (signal.aborted) {
        throw err;
      }
      console.error('tie-break failed for one group', err);
      return;
    }
    const byId = new Map(members.map((c) => [c.id, c]));
    const base = { group: index, anchor: members[0].score, size: members.length, margin };
    let position = 1;
    for (const r of ranking) {
      const c = byId.get(r.id);
      if (c && !c.tieBreak) {
        c.tieBreak = { ...base, position: position++, rationale: r.rationale };
      }
    }
    for (const c of members) {
      c.tieBreak ??= { ...base, position: position++, rationale: '' };
    }
  });
  if (signal.aborted) {
    throw Object.assign(new Error('Run stopped'), { name: 'AbortError' });
  }
}

/**
 * Throws when the model can't be called: no connection is configured, or the run was created with another provider
 * (its model name would mean nothing there).
 * @param {RunMeta} [meta]
 */
function assertReady(meta) {
  if (!isConfigured()) {
    throw new Error(notConfiguredMessage());
  }
  const runProvider = meta?.provider || 'azure';
  if (meta && runProvider !== providerName()) {
    throw new Error(
      `This analysis was created with ${PROVIDER_LABELS[runProvider]} and model "${meta.model}". Switch the provider back in Settings to continue it.`,
    );
  }
}

/** @param {{ jobPrompt: string, folder: string, name?: string }} input */
export async function startRun({ jobPrompt, folder, name }) {
  assertReady();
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
    provider: providerName(),
    presentationWeight: presentationWeight(),
    tieMargin: currentTieMargin(),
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
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  assertReady(meta);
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
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  assertReady(meta);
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
  if (meta.status !== 'stopped') {
    assertReady(meta);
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

/**
 * Gives failed resumes a fresh set of attempts and processes them again. Finished results are kept.
 * @param {string} id
 */
export async function retryFailed(id) {
  if (isActive(id)) {
    throw new Error('Run is already in progress');
  }
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  assertReady(meta);
  if (meta.status === 'review') {
    throw new Error('Approve the rubric to start the evaluation');
  }
  if (meta.status === 'cancelled') {
    throw new Error('This run was cancelled');
  }
  const [rubric, results] = await Promise.all([getRubric(id), getResults(id)]);
  const failed = results.candidates.filter((c) => c.status !== 'done');
  if (!failed.length) {
    throw new Error('No failed resumes to retry');
  }
  const prior = results.candidates.map((c) => (c.status === 'done' ? c : { ...c, attempts: 0 }));
  const files = await runFiles(meta, prior);
  meta.files = files;
  meta.total = files.length;
  meta.status = 'running';
  meta.error = null;
  delete meta.interrupted;
  await saveMeta(id, meta);
  launch(id, meta, {
    files,
    rubric,
    prior,
    message: `Retrying ${failed.length} failed resume(s)…`,
  });
  return { retried: failed.length, meta };
}

/**
 * Adds PDFs to a run: those in `dir` (a new upload) and any new ones in the run's own folder. Files whose content
 * is already in the run are skipped. A finished run starts processing the new files right away; a paused run or
 * one awaiting rubric approval picks them up when it continues.
 * @param {string} id
 * @param {string} [dir]
 */
export async function addResumes(id, dir) {
  if (isActive(id)) {
    throw new Error('Wait for the analysis to finish before adding resumes');
  }
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  if (meta.status === 'cancelled') {
    throw new Error('This run was cancelled');
  }
  const results = await getResults(id);
  const known = [...new Set([...(meta.files || []), ...results.candidates.map((c) => c.path).filter(Boolean)])];
  const incoming = [...(await runFiles(meta, results.candidates)), ...(dir ? await listPdfs(dir) : [])];
  const fresh = [...new Set(incoming)].filter((f) => !known.includes(f));
  if (!fresh.length) {
    return { added: 0, duplicates: 0, meta };
  }
  /** @type {Set<string>} */
  const hashes = new Set(results.candidates.map((c) => c.id));
  for (const f of known) {
    if (!results.candidates.some((c) => c.path === f)) {
      hashes.add(sha(await readFile(f).catch(() => Buffer.alloc(0))));
    }
  }
  /** @type {string[]} */
  const added = [];
  let duplicates = 0;
  for (const f of fresh) {
    const h = sha(await readFile(f));
    if (hashes.has(h)) {
      duplicates++;
      continue;
    }
    hashes.add(h);
    added.push(f);
  }
  if (!added.length) {
    return { added: 0, duplicates, meta };
  }
  meta.files = [...known, ...added];
  meta.total = meta.files.length;
  if (meta.status === 'done' || meta.status === 'error') {
    assertReady(meta);
    const rubric = await getRubric(id);
    meta.status = 'running';
    meta.error = null;
    await saveMeta(id, meta);
    launch(id, meta, {
      files: meta.files,
      rubric,
      prior: results.candidates,
      message: `Analyzing ${added.length} new resume(s)…`,
    });
  } else {
    await saveMeta(id, meta);
  }
  return { added: added.length, duplicates, meta };
}

// Rough output sizes per call, in tokens. Reasoning models also bill hidden reasoning tokens as output.
const OUTPUT_TOKENS = { profile: 800, evaluation: 1500, presentation: 1000, ocr: 800, tieBreak: 600 };
// A high-detail page image costs roughly this many input tokens.
const OCR_INPUT_TOKENS = 1100;
// Assumed text length of a scanned resume that has not been read yet.
const OCR_TEXT_CHARS = 3000;
const CHARS_PER_TOKEN = 4;

/**
 * Approximate model calls, tokens and cost to (re)process a run with the given rubric. Results that are already
 * cached are not counted, since they cost nothing.
 * @param {string} id
 * @param {Rubric | null} [rubricOverride] Defaults to the saved rubric.
 * @returns {Promise<Estimate>}
 */
export async function estimateRun(id, rubricOverride) {
  const meta = await getMeta(id);
  if (!meta) {
    throw new Error('Run not found');
  }
  const rubric = rubricOverride || (await getRubric(id));
  if (!rubric) {
    throw new Error('The rubric is not ready yet');
  }
  const results = await getResults(id);
  const files = await runFiles(meta, results.candidates);
  const rubricKey = sha(JSON.stringify(rubric));
  const prior = new Map(results.candidates.map((c) => [c.path, c]));
  const overhead = promptOverhead(rubric, meta.jobPrompt);
  const est = { files: 0, cached: 0, ocrPages: 0, calls: 0, inputTokens: 0, outputTokens: 0 };
  /** @param {number} chars @param {number} output */
  const call = (chars, output) => {
    est.calls++;
    est.inputTokens += Math.ceil(chars / CHARS_PER_TOKEN);
    est.outputTokens += output;
  };
  let candidates = 0;
  for (const file of files) {
    const p = prior.get(file);
    // Re-scoring gives failed files a fresh set of attempts.
    const keep =
      p &&
      ((p.status === 'done' && p.rubricKey === rubricKey) ||
        (p.status === 'error' && (p.attempts || 0) >= MAX_ATTEMPTS && !rubricOverride));
    if (keep) {
      candidates += p.status === 'done' ? 1 : 0;
      continue;
    }
    /** @type {Buffer} */
    let buf;
    try {
      buf = await readFile(file);
    } catch {
      continue;
    }
    const fileHash = sha(buf);
    const doc = await cached(`text-v${TEXT_VERSION}`, fileHash, () => pdfToText(file)).catch(() => null);
    if (!doc) {
      continue;
    }
    est.files++;
    let { text, coverLetter, needsOcr } = await documentText(file, fileHash, doc, meta.model, false);
    if (needsOcr) {
      est.ocrPages += needsOcr;
      for (let i = 0; i < needsOcr; i++) {
        est.calls++;
        est.inputTokens += OCR_INPUT_TOKENS;
        est.outputTokens += OUTPUT_TOKENS.ocr;
      }
      text = 'x'.repeat(OCR_TEXT_CHARS);
    } else if (text.length < MIN_TEXT_CHARS) {
      continue;
    }
    candidates++;
    const keys = cacheKeys({ text, coverLetter, rubricKey, guidelines: meta.jobPrompt, model: meta.model });
    const [hasProfile, hasEval, hasPresentation] = needsOcr
      ? [false, false, false]
      : await Promise.all([
          hasCached('profile', keys.profile),
          hasCached('eval', keys.eval),
          hasCached('presentation', keys.presentation),
        ]);
    const resume = Math.min(text.length, 30000);
    const cover = Math.min(coverLetter.length, 8000);
    if (hasProfile && hasEval && hasPresentation) {
      est.cached++;
    }
    if (!hasProfile) {
      call(overhead.profile + resume, OUTPUT_TOKENS.profile);
    }
    if (!hasEval) {
      // The evaluation also receives the extracted profile, roughly as long as its output.
      call(overhead.evaluation + resume + cover + OUTPUT_TOKENS.profile * CHARS_PER_TOKEN, OUTPUT_TOKENS.evaluation);
    }
    if (!hasPresentation) {
      call(overhead.presentation + resume + cover, OUTPUT_TOKENS.presentation);
    }
  }
  // Tie-breaks depend on the scores, so assume about one group per MAX_TIE_GROUP candidates.
  for (let i = 0; i < Math.floor(candidates / MAX_TIE_GROUP); i++) {
    call(JSON.stringify(rubric).length + MAX_TIE_GROUP * 3000, OUTPUT_TOKENS.tieBreak);
  }
  return { ...est, cost: tokenCost(est.inputTokens, est.outputTokens) };
}

/** @param {number} inputTokens @param {number} outputTokens @returns {number | null} */
export function tokenCost(inputTokens, outputTokens) {
  const p = prices();
  if (p.input == null && p.output == null) {
    return null;
  }
  return ((p.input ?? 0) * inputTokens + (p.output ?? 0) * outputTokens) / 1e6;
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
