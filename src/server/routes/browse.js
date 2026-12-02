import { Hono } from 'hono';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { APP_DIR, DATA_DIR } from '../../env.js';
import { fail } from '../http.js';

/**
 * Lists the subfolders of a directory so the UI can offer a folder picker.
 * Hidden folders are skipped; `pdfs` counts PDF files directly inside the directory.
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
  const pdfs = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf')).length;
  const parent = path.dirname(dir);
  return c.json({ path: dir, parent: parent === dir ? null : parent, folders, pdfs });
});
