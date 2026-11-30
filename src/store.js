import { mkdir, readFile, writeFile, readdir, rename, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DATA_DIR } from './env.js';

export const ROOT = DATA_DIR;
export const RUNS_DIR = path.join(ROOT, 'runs');
export const CACHE_DIR = path.join(ROOT, 'cache');
export const UPLOADS_DIR = path.join(ROOT, 'uploads');

/** @typedef {import('./types.js').RunMeta} RunMeta */
/** @typedef {import('./types.js').Rubric} Rubric */
/** @typedef {import('./types.js').Results} Results */
/** @typedef {import('./types.js').Reviews} Reviews */

/** @param {string | Buffer} data */
export const sha = (data) => createHash('sha256').update(data).digest('hex').slice(0, 24);

/**
 * @template T
 * @param {string} file
 * @param {T} [fallback]
 * @returns {Promise<any>}
 */
export async function readJSON(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback ?? null;
  }
}

/** @param {string} file @param {unknown} data */
export async function writeJSON(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, file);
}

/** @param {string} id */
export const runDir = (id) => path.join(RUNS_DIR, id);

/**
 * Returns the cached JSON value for kind/key, computing and storing it on a miss.
 * @template T
 * @param {string} kind
 * @param {string} key
 * @param {() => Promise<T>} compute
 * @returns {Promise<T>}
 */
export async function cached(kind, key, compute) {
  const hit = await readCached(kind, key);
  if (hit) {
    return hit;
  }
  const value = await compute();
  await writeJSON(cacheFile(kind, key), value);
  return value;
}

/** @param {string} kind @param {string} key */
const cacheFile = (kind, key) => path.join(CACHE_DIR, kind, `${key}.json`);

/** @param {string} kind @param {string} key @returns {Promise<any>} The cached value, or null. */
export const readCached = (kind, key) => readJSON(cacheFile(kind, key));

/** @param {string} kind @param {string} key */
export const hasCached = (kind, key) =>
  access(cacheFile(kind, key)).then(
    () => true,
    () => false,
  );

/** @returns {Promise<RunMeta[]>} */
export async function listRuns() {
  await mkdir(RUNS_DIR, { recursive: true });
  const ids = await readdir(RUNS_DIR);
  const runs = [];
  for (const id of ids) {
    const meta = await readJSON(path.join(runDir(id), 'meta.json'));
    if (meta) {
      runs.push(meta);
    }
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** @param {string} id @returns {Promise<RunMeta | null>} */
export const getMeta = (id) => readJSON(path.join(runDir(id), 'meta.json'));
/** @param {string} id @returns {Promise<Rubric | null>} */
export const getRubric = (id) => readJSON(path.join(runDir(id), 'rubric.json'));
/** @param {string} id @returns {Promise<Results>} */
export const getResults = (id) => readJSON(path.join(runDir(id), 'results.json'), { candidates: [] });
/** @param {string} id @returns {Promise<Reviews>} */
export const getReviews = (id) => readJSON(path.join(runDir(id), 'reviews.json'), {});
/** @param {string} id @param {RunMeta} m */
export const saveMeta = (id, m) => writeJSON(path.join(runDir(id), 'meta.json'), m);
/** @param {string} id @param {Rubric} r */
export const saveRubric = (id, r) => writeJSON(path.join(runDir(id), 'rubric.json'), r);
/** @param {string} id @param {Results} r */
export const saveResults = (id, r) => writeJSON(path.join(runDir(id), 'results.json'), r);
/** @param {string} id @param {Reviews} r */
export const saveReviews = (id, r) => writeJSON(path.join(runDir(id), 'reviews.json'), r);
