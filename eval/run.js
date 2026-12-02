// LLM evaluation harness: runs the real pipeline on labelled synthetic resumes and measures
// judgement quality against the labels and a saved baseline. Calls the configured model (costs money).
//
//   npm run eval                       one repeat over all jobs
//   npm run eval -- --repeats 3        also measures consistency (flip rate)
//   npm run eval -- --job backend      a single job
//   npm run eval -- --update-baseline  save this run as the new baseline
import { mkdtemp, writeFile, rm, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadJobs, writePdfs, PRIVACY_MARKER } from './cases.js';
import { scoreJob, summarize, regressions, validateLabels } from './metrics.js';

const EVAL_DIR = import.meta.dirname;
const RESULTS_DIR = path.join(EVAL_DIR, 'results');

const { values: args } = parseArgs({
  options: {
    repeats: { type: 'string', default: '1' },
    job: { type: 'string' },
    concurrency: { type: 'string', default: '6' },
    tolerance: { type: 'string', default: '5' },
    'update-baseline': { type: 'boolean', default: false },
  },
});
const repeats = Math.max(1, Number(args.repeats) || 1);
const concurrency = Math.max(1, Number(args.concurrency) || 6);

// Isolate the app's data dir so evals never read or pollute the real cache, and start each repeat
// with an empty cache so repeats are independent model calls. Must happen before importing src/.
const dataDir = await mkdtemp(path.join(tmpdir(), 'resumesift-eval-'));
await writeFile(path.join(dataDir, '.env'), '');
process.env.DATA_DIR = dataDir;
process.env.ENV_FILE = path.join(dataDir, '.env');
const { processFile, breakTies } = await import('../src/pipeline.js');
const { rankCandidates } = await import('../src/score.js');
const { pdfToText } = await import('../src/pdf.js');
const { isConfigured, modelName, providerName, notConfiguredMessage } = await import('../src/llm.js');
const { sha, CACHE_DIR } = await import('../src/store.js');

if (!isConfigured()) {
  console.error(`${notConfiguredMessage()} Fill in .env (see .env.example) before running evals.`);
  process.exit(1);
}

// Scores differ between models, so each provider and model has its own baseline. Azure keeps the original file.
const BASELINE = path.join(
  EVAL_DIR,
  providerName() === 'azure'
    ? 'baseline.json'
    : `baseline-${providerName()}-${modelName().replace(/[^\w.-]+/g, '_')}.json`,
);

/**
 * @template T
 * @param {T[]} items
 * @param {(item: T) => Promise<void>} fn
 */
async function pool(items, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (i < items.length) {
        await fn(items[i++]);
      }
    }),
  );
}

const jobs = await loadJobs(args.job);
for (const job of jobs) {
  const problems = validateLabels(
    job.labels,
    job.rubric,
    job.candidates.map((c) => c.id),
  );
  if (problems.length) {
    throw new Error(`Invalid labels for ${job.name}:\n  ${problems.join('\n  ')}`);
  }
}

const started = Date.now();
console.log(`Model: ${modelName()} | jobs: ${jobs.map((j) => j.name).join(', ')} | repeats: ${repeats}\n`);

/** @type {{ check: string, candidate: string, detail: string }[]} */
const privacyFails = [];
/** @type {Record<string, { pdfs: Map<string, string>, docs: Map<string, { text: string, coverLetter: string }>, repeats: import('./metrics.js').Repeat[] }>} */
const state = {};
for (const job of jobs) {
  const pdfs = await writePdfs(job, path.join(dataDir, 'pdfs', job.name));
  const docs = new Map();
  for (const [id, file] of pdfs) {
    const doc = await pdfToText(file);
    if (`${doc.text}\n${doc.coverLetter}`.includes(PRIVACY_MARKER)) {
      privacyFails.push({ check: 'privacy', candidate: id, detail: 'questionnaire text in model input' });
    }
    docs.set(id, { text: doc.text, coverLetter: doc.coverLetter });
  }
  state[job.name] = { pdfs, docs, repeats: [] };
}

for (let r = 1; r <= repeats; r++) {
  await rm(CACHE_DIR, { recursive: true, force: true });
  for (const job of jobs) {
    const { pdfs, docs } = state[job.name];
    const rubricKey = sha(JSON.stringify(job.rubric));
    /** @type {Map<string, import('../src/types.js').Candidate>} */
    const results = new Map();
    let done = 0;
    await pool([...pdfs], async ([id, file]) => {
      try {
        results.set(id, await processFile(file, job.rubric, rubricKey, job.jobPrompt));
      } catch (err) {
        results.set(
          id,
          /** @type {any} */ ({ id, status: 'error', error: err instanceof Error ? err.message : String(err) }),
        );
      }
      process.stdout.write(`\r[repeat ${r}/${repeats}] ${job.name}: ${++done}/${pdfs.size} candidates`);
    });

    // Rank only the base candidates, as one pool; variants are compared to their base separately.
    const base = job.candidates.map((c) => /** @type {import('../src/types.js').Candidate} */ (results.get(c.id)));
    try {
      await breakTies(job.rubric, base);
    } catch (err) {
      console.error(`\n  tie-break failed: ${err instanceof Error ? err.message : err}`);
    }
    rankCandidates(base);
    process.stdout.write('\n');

    /** @type {import('./metrics.js').Repeat} */
    const repeat = {};
    for (const [id, c] of results) {
      const doc = docs.get(id) ?? { text: '', coverLetter: '' };
      repeat[id] = {
        status: c.status,
        error: c.error,
        evaluation: c.evaluation,
        presentation: c.presentation,
        fitScore: c.fitScore,
        presentationScore: c.presentationScore,
        disqualified: c.disqualified,
        rank: c.rank ?? null,
        resumeText: doc.text,
        coverLetterText: doc.coverLetter,
      };
    }
    state[job.name].repeats.push(repeat);
  }
}

const perJob = jobs.map((job) => ({
  job: job.name,
  ...scoreJob({ labels: job.labels, repeats: state[job.name].repeats }),
}));
const metrics = summarize(perJob.map((j) => j.tally));
const hardFails = [
  ...privacyFails,
  ...perJob.flatMap((j) => j.hardFails.map((f) => ({ ...f, candidate: `${j.job}/${f.candidate}` }))),
];

/** @type {any} */
let baseline = null;
try {
  baseline = JSON.parse(await readFile(BASELINE, 'utf8'));
} catch {
  // no baseline yet
}
const regressed = baseline ? regressions(metrics, baseline.metrics, Number(args.tolerance)) : [];

console.log('\nMismatches vs labels:');
for (const j of perJob) {
  for (const m of j.mismatches) {
    console.log(
      `  ${j.job}/${m.candidate} ${m.item}: expected ${m.expected}, got ${m.got}${m.note ? `  (${m.note})` : ''}`,
    );
  }
}
if (!perJob.some((j) => j.mismatches.length)) {
  console.log('  none');
}

console.log('\nMetrics:');
const rows = Object.entries(metrics).map(([metric, value]) => {
  const base = baseline?.metrics?.[metric];
  const delta = value != null && base != null ? value - base : null;
  return {
    metric,
    value: value ?? 'n/a',
    baseline: base ?? 'n/a',
    delta: delta == null ? '' : `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`,
  };
});
console.table(rows);

if (hardFails.length) {
  console.log('\nHard failures:');
  for (const f of hardFails) {
    console.log(`  [${f.check}] ${f.candidate}: ${f.detail}`);
  }
}
if (regressed.length) {
  console.log(`\nRegressions (more than ${args.tolerance} points worse than baseline):`);
  for (const r of regressed) {
    console.log(`  ${r.metric}: ${r.baseline} -> ${r.current}`);
  }
}

const result = {
  createdAt: new Date().toISOString(),
  provider: providerName(),
  model: modelName(),
  repeats,
  jobs: jobs.map((j) => j.name),
  durationSec: Math.round((Date.now() - started) / 1000),
  metrics,
  hardFails,
  regressions: regressed,
  details: perJob.map(({ job, tally, mismatches }) => ({ job, tally, mismatches })),
  raw: Object.fromEntries(jobs.map((j) => [j.name, state[j.name].repeats])),
};
await mkdir(RESULTS_DIR, { recursive: true });
const resultFile = path.join(RESULTS_DIR, `${result.createdAt.replace(/[:.]/g, '-')}.json`);
await writeFile(resultFile, JSON.stringify(result, null, 2));
console.log(`\nFull results: ${path.relative(process.cwd(), resultFile)}`);

if (args['update-baseline']) {
  if (args.job) {
    console.warn('Warning: baseline saved from a single job; metrics are not comparable with full runs.');
  }
  const { raw, details, ...summary } = result;
  await writeFile(BASELINE, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`Baseline updated: ${path.relative(process.cwd(), BASELINE)}`);
}
await rm(dataDir, { recursive: true, force: true });

const failed = hardFails.length > 0 || regressed.length > 0;
console.log(failed ? '\n✖ Eval failed' : '\n✔ Eval passed');
process.exit(failed ? 1 : 0);
