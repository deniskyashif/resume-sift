import { Hono } from 'hono';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { APP_DIR, DATA_DIR } from '../../env.js';
import { fail } from '../http.js';

/** Subfolders beyond this many are listed without a PDF count. */
const MAX_COUNTED = 200;

/** @param {import('node:fs').Dirent[]} entries */
const countPdfs = (entries) => entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf')).length;

/**
 * Counts PDFs directly inside a folder; null when it cannot be read.
 * @param {string} dir
 */
async function pdfCount(dir) {
  try {
    return countPdfs(await readdir(dir, { withFileTypes: true }));
  } catch {
    return null;
  }
}

/** @returns {Promise<{ label: string, path: string }[]>} */
async function shortcuts() {
  const home = os.homedir();
  const candidates = [
    { label: 'Home', path: home },
    { label: 'Desktop', path: path.join(home, 'Desktop') },
    { label: 'Downloads', path: path.join(home, 'Downloads') },
    { label: 'Documents', path: path.join(home, 'Documents') },
  ];
  const exists = await Promise.all(
    candidates.map((s) =>
      stat(s.path).then(
        (st) => st.isDirectory(),
        () => false,
      ),
    ),
  );
  return candidates.filter((_, i) => exists[i]);
}

/**
 * Lists the subfolders of a directory so the UI can offer a folder picker.
 * Hidden folders are skipped; `files` lists PDF files directly inside the directory and `pdfs` counts them,
 * `counts` maps subfolder names to their own PDF count (only for the first MAX_COUNTED subfolders),
 * and `shortcuts` lists common locations that exist on this machine.
 */
export const browse = new Hono().get('/', async (c) => {
  const requested = c.req.query('path');
  const dir = path.resolve(DATA_DIR, requested || APP_DIR);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return fail(400, `Cannot read folder: ${dir}`);
  }
  const folders = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
  const counted = folders.slice(0, MAX_COUNTED);
  const [values, places] = await Promise.all([
    Promise.all(counted.map((name) => pdfCount(path.join(dir, name)))),
    shortcuts(),
  ]);
  /** @type {Record<string, number>} */
  const counts = {};
  counted.forEach((name, i) => {
    const n = values[i];
    if (n !== null) {
      counts[name] = n;
    }
  });
  const files = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
  const parent = path.dirname(dir);
  return c.json({
    path: dir,
    parent: parent === dir ? null : parent,
    folders,
    pdfs: files.length,
    files,
    counts,
    shortcuts: places,
  });
});
