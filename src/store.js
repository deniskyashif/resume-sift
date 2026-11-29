import { mkdir, readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DATA_DIR } from './env.js';

export const ROOT = DATA_DIR;
export const RUNS_DIR = path.join(ROOT, 'runs');
export const CACHE_DIR = path.join(ROOT, 'cache');
export const UPLOADS_DIR = path.join(ROOT, 'uploads');

export const sha = (data) => createHash('sha256').update(data).digest('hex').slice(0, 24);

export async function readJSON(file, fallback = null) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export async function writeJSON(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, file);
}

export const runDir = (id) => path.join(RUNS_DIR, id);

export async function cached(kind, key, compute) {
  const file = path.join(CACHE_DIR, kind, `${key}.json`);
  const hit = await readJSON(file);
  if (hit) return hit;
  const value = await compute();
  await writeJSON(file, value);
  return value;
}

export async function listRuns() {
  await mkdir(RUNS_DIR, { recursive: true });
  const ids = await readdir(RUNS_DIR);
  const runs = [];
  for (const id of ids) {
    const meta = await readJSON(path.join(runDir(id), 'meta.json'));
    if (meta) runs.push(meta);
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const getMeta = (id) => readJSON(path.join(runDir(id), 'meta.json'));
export const getRubric = (id) => readJSON(path.join(runDir(id), 'rubric.json'));
export const getResults = (id) => readJSON(path.join(runDir(id), 'results.json'), { candidates: [] });
export const saveMeta = (id, m) => writeJSON(path.join(runDir(id), 'meta.json'), m);
export const saveRubric = (id, r) => writeJSON(path.join(runDir(id), 'rubric.json'), r);
export const saveResults = (id, r) => writeJSON(path.join(runDir(id), 'results.json'), r);
export const getReviews = (id) => readJSON(path.join(runDir(id), 'reviews.json'), {});
export const saveReviews = (id, r) => writeJSON(path.join(runDir(id), 'reviews.json'), r);
