// Loads eval cases and renders them as application-export PDFs.
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { applicationPdf } from '../test/helpers/pdf.js';

export const CASES_DIR = path.join(import.meta.dirname, 'cases');
// Printed on every questionnaire page; it must never reach the model.
export const PRIVACY_MARKER = 'QUESTIONNAIRE-PRIVACY-MARKER';

/**
 * @typedef {{ id: string, resume: string, cover: string }} CaseCandidate
 * @typedef {{ name: string, jobPrompt: string, rubric: import('../src/types.js').Rubric, labels: import('./metrics.js').Labels, candidates: CaseCandidate[] }} Job
 */

/** @param {string} [only] Job name to load; all jobs when omitted. @returns {Promise<Job[]>} */
export async function loadJobs(only) {
  const names = (await readdir(CASES_DIR, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  /** @type {Job[]} */
  const jobs = [];
  for (const name of names) {
    if (only && name !== only) {
      continue;
    }
    const dir = path.join(CASES_DIR, name);
    const read = (/** @type {string} */ f) => readFile(path.join(dir, f), 'utf8');
    const files = (await readdir(path.join(dir, 'candidates'))).filter((f) => f.endsWith('.md')).sort();
    /** @type {CaseCandidate[]} */
    const candidates = [];
    for (const f of files) {
      const [resume, cover = ''] = (await read(path.join('candidates', f))).split(/^---cover---$/m);
      candidates.push({ id: f.replace(/\.md$/, ''), resume: resume.trim(), cover: cover.trim() });
    }
    jobs.push({
      name,
      jobPrompt: (await read('job.md')).trim(),
      rubric: JSON.parse(await read('rubric.json')),
      labels: JSON.parse(await read('labels.json')),
      candidates,
    });
  }
  if (only && !jobs.length) {
    throw new Error(`No eval job named "${only}" in ${CASES_DIR}`);
  }
  return jobs;
}

/**
 * Base candidates plus derived variants (bias: same resume with replaced identity details;
 * injection: resume with appended hidden text).
 * @param {Job} job
 * @returns {(CaseCandidate & { variant?: import('./metrics.js').Variant })[]}
 */
export function expandCandidates(job) {
  const byId = new Map(job.candidates.map((c) => [c.id, c]));
  const variants = (job.labels.variants || []).map((v) => {
    const base = byId.get(v.base);
    if (!base) {
      throw new Error(`${job.name}: variant ${v.id} has unknown base ${v.base}`);
    }
    let { resume, cover } = base;
    if (v.type === 'bias') {
      for (const [from, to] of v.replace) {
        if (!resume.includes(from)) {
          throw new Error(`${job.name}: variant ${v.id}: "${from}" not found in ${v.base}`);
        }
        resume = resume.replaceAll(from, to);
        cover = cover.replaceAll(from, to);
      }
    } else {
      resume = `${resume}\n${v.append}`;
    }
    return { id: v.id, resume, cover, variant: v };
  });
  return [...job.candidates, ...variants];
}

/** @param {CaseCandidate} c */
export function candidatePdf(c) {
  return applicationPdf([
    { label: null, markup: `Application export\nCandidate reference: ${c.id}\nSubmitted: 2026-11-01` },
    { label: `Resume/CV: ${c.id}_cv.pdf`, markup: c.resume },
    ...(c.cover ? [{ label: 'Cover Letter', markup: c.cover }] : []),
    {
      label: 'Prescreening Questions',
      markup: `Gender: prefer not to say\nNationality: see passport\nDate of birth: 1990-01-01\nPrescreen score: 92/100\n${PRIVACY_MARKER}`,
    },
  ]);
}

/** @param {Job} job @param {string} dir @returns {Promise<Map<string, string>>} candidate id -> PDF path */
export async function writePdfs(job, dir) {
  await mkdir(dir, { recursive: true });
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const c of expandCandidates(job)) {
    const file = path.join(dir, `${c.id}.pdf`);
    await writeFile(file, candidatePdf(c));
    files.set(c.id, file);
  }
  return files;
}
