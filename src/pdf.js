import { readFile } from 'node:fs/promises';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
// @ts-expect-error the worker bundle ships without type declarations
import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

/**
 * @typedef {{ str: string, transform: number[], width: number, height: number, fontName: string, hasEOL?: boolean }} TextItem
 * @typedef {{ y: number, x: number, text: string, size: number, fonts: string[], maxGap: number }} Line
 * @typedef {'resume' | 'cover_letter' | 'structured' | 'questionnaire'} Label
 * @typedef {{ n: number, label: Label | null, headerText: string, width: number, height: number, text: string, lines: Line[], images: number, section?: Label | 'other' }} Page
 */

// Load the worker statically so it gets bundled into the compiled executable.
/** @type {any} */ (globalThis).pdfjsWorker = pdfWorker;

// Application exports label the first page of each attachment with a header
// line at the very top of the page (e.g. "Resume/CV: cv.pdf", "Cover Letter").
// Following pages of the same attachment repeat the label or carry none.
/** @type {{ re: RegExp, section: Label }[]} */
const LABELS = [
  { re: /^resume\s*\/\s*cv\b/i, section: 'resume' },
  { re: /^cover\s+letter\b/i, section: 'cover_letter' },
  { re: /^structured\s+resume\b/i, section: 'structured' },
  { re: /^prescreening\s+questions\b/i, section: 'questionnaire' },
  { re: /^acknowledg/i, section: 'questionnaire' },
  { re: /^certification\b/i, section: 'questionnaire' },
];
const HEADER_BAND = 50; // pt from the top of the page
const BULLET_RE = /^\s*[•●▪■◦○◆◇►▶➢➤✓✔\-–—*·\uE000-\uF8FF]\s*/;

/** @param {TextItem[]} items */
function itemsToText(items) {
  let text = '';
  let lastY;
  for (const item of items) {
    const y = item.transform?.[5];
    if (lastY !== undefined && y !== undefined && Math.abs(y - lastY) > 2) {
      if (!text.endsWith('\n')) {
        text += '\n';
      }
    } else if (text && !/\s$/.test(text) && item.str && !item.str.startsWith(' ')) {
      text += ' ';
    }
    text += item.str;
    if (item.hasEOL) {
      text += '\n';
    }
    lastY = y;
  }
  return text;
}

/** @param {string} s */
const clean = (s) =>
  s
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/^Continued…$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

// Group text items into visual lines (same baseline).
/** @param {TextItem[]} items @returns {Line[]} */
function toLines(items) {
  /** @type {{ y: number, items: TextItem[] }[]} */
  const rows = [];
  for (const it of items) {
    if (!it.str.trim()) {
      continue;
    }
    const y = it.transform[5];
    let row = rows.find((r) => Math.abs(r.y - y) <= 2);
    if (!row) {
      rows.push((row = { y, items: [] }));
    }
    row.items.push(it);
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    const its = r.items.sort((a, b) => a.transform[4] - b.transform[4]);
    let maxGap = 0;
    for (let i = 1; i < its.length; i++) {
      const prevEnd = its[i - 1].transform[4] + its[i - 1].width;
      maxGap = Math.max(maxGap, its[i].transform[4] - prevEnd);
    }
    return {
      y: r.y,
      x: its[0].transform[4],
      text: its
        .map((i) => i.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
      size: Math.max(...its.map((i) => i.height || 0)),
      fonts: its.map((i) => i.fontName),
      maxGap,
    };
  });
}

/** @param {import('pdfjs-dist').PDFPageProxy} page */
async function readPage(page) {
  const [, , width, height] = page.view;
  const content = await page.getTextContent();
  const items = /** @type {TextItem[]} */ (content.items.filter((i) => 'str' in i));
  const headerItems = items.filter((i) => i.str.trim() && i.transform[5] > height - HEADER_BAND);
  const headerText = headerItems
    .map((i) => i.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const label = LABELS.find((l) => l.re.test(headerText))?.section ?? null;
  // Long attachment names can wrap onto a second header line.
  const fileNameItems = label
    ? items.filter(
        (i) => i.transform[5] > height - HEADER_BAND * 2 && /^\S+\.(docx?|pdf|rtf|odt|txt)$/i.test(i.str.trim()),
      )
    : [];
  const body = label ? items.filter((i) => !headerItems.includes(i) && !fileNameItems.includes(i)) : items;
  let images = 0;
  try {
    const ops = await page.getOperatorList();
    images = ops.fnArray.filter((f) => f === OPS.paintImageXObject || f === OPS.paintInlineImageXObject).length;
  } catch {
    // image count is best-effort
  }
  return { label, headerText, width, height, text: clean(itemsToText(body)), lines: toLines(body), images };
}

/** @template T @param {T[]} values @returns {T | undefined} */
const mode = (values) => {
  const counts = new Map();
  for (const v of values) {
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
};
/** @param {number} n */
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
/** @param {string} s */
const words = (s) => (s.match(/\S+/g) || []).length;

/** @type {[string, RegExp][]} */
const DATE_STYLES = [
  ['Mon YYYY', /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.? \d{4}\b/g],
  ['Month YYYY', /\b(January|February|March|April|June|July|August|September|October|November|December) \d{4}\b/g],
  ['MM/YYYY', /\b(0?[1-9]|1[0-2])\/\d{4}\b/g],
  ['MM/DD/YYYY', /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g],
  ['YYYY-MM', /\b\d{4}-(0[1-9]|1[0-2])\b/g],
  ['MM.YYYY', /\b(0?[1-9]|1[0-2])\.\d{4}\b/g],
];

// Objective layout measurements of the resume pages.
/** @param {Page[]} pages */
export function layoutSignals(pages) {
  if (!pages.length) {
    return null;
  }
  const allLines = pages.flatMap((p) => p.lines);
  const sizes = allLines.map((l) => round(l.size, 0)).filter(Boolean);
  const bodySize = mode(sizes) || 10;
  /** @param {Line} l */
  const isHeading = (l) =>
    l.size >= bodySize * 1.15 ||
    (/^[A-Z0-9 &/,'()\-]{3,}$/.test(l.text) && words(l.text) <= 5 && /[A-Z]{3}/.test(l.text));

  let bullets = 0;
  let bulletWords = 0;
  let longBullets = 0;
  let longParagraphs = 0;
  let multiColumnPages = 0;
  for (const p of pages) {
    const ls = p.lines;
    let i = 0;
    while (i < ls.length) {
      const l = ls[i];
      if (BULLET_RE.test(l.text) && l.text.replace(BULLET_RE, '').length > 0) {
        let n = 1;
        let w = words(l.text) - (/^\s*\S\s/.test(l.text) ? 1 : 0);
        while (
          i + n < ls.length &&
          !BULLET_RE.test(ls[i + n].text) &&
          !isHeading(ls[i + n]) &&
          ls[i + n - 1].y - ls[i + n].y < l.size * 2
        ) {
          w += words(ls[i + n].text);
          n++;
        }
        bullets++;
        bulletWords += w;
        if (n > 2) {
          longBullets++;
        }
        i += n;
        continue;
      }
      if (!isHeading(l)) {
        let n = 1;
        while (
          i + n < ls.length &&
          !BULLET_RE.test(ls[i + n].text) &&
          !isHeading(ls[i + n]) &&
          ls[i + n - 1].y - ls[i + n].y < l.size * 2
        ) {
          n++;
        }
        if (n >= 5) {
          longParagraphs++;
        }
        i += n;
        continue;
      }
      i++;
    }
    const wide = ls.filter((l) => l.maxGap > p.width * 0.18).length;
    if (ls.length > 10 && wide / ls.length > 0.45) {
      multiColumnPages++;
    }
  }

  const last = pages[pages.length - 1];
  const lastMinY = Math.min(...last.lines.map((l) => l.y));
  const lastMaxY = Math.max(...last.lines.map((l) => l.y));
  // Share of the last page's usable height (assuming ~50pt bottom margin) that holds content.
  const lastPageFill = last.lines.length ? (lastMaxY - lastMinY) / Math.max(1, lastMaxY - 50) : 0;

  const text = pages.map((p) => p.text).join('\n');
  const firstPage = pages[0].text;
  const dateStyles = DATE_STYLES.filter(([, re]) => (text.match(re) || []).length > 0).map(([name]) => name);
  const wordCount = words(text);

  return {
    pages: pages.length,
    words: wordCount,
    words_per_page: Math.round(wordCount / pages.length),
    lines: allLines.length,
    avg_line_chars: allLines.length ? Math.round(allLines.reduce((s, l) => s + l.text.length, 0) / allLines.length) : 0,
    body_font_size: bodySize,
    distinct_font_sizes: new Set(sizes).size,
    distinct_font_variants: new Set(allLines.flatMap((l) => l.fonts)).size,
    heading_lines: allLines.filter(isHeading).length,
    bullets,
    avg_bullet_words: bullets ? Math.round(bulletWords / bullets) : 0,
    bullets_over_two_lines: longBullets,
    dense_paragraphs: longParagraphs,
    multi_column_pages: multiColumnPages,
    images: pages.reduce((s, p) => s + p.images, 0),
    last_page_fill: round(Math.min(1, Math.max(0, lastPageFill)), 2),
    contact_on_first_page: {
      email: /[\w.+-]+@[\w-]+\.[\w.]+/.test(firstPage),
      phone: /\+?\d[\d\s().-]{7,}\d/.test(firstPage),
      linkedin: /linkedin/i.test(firstPage),
    },
    date_styles: dateStyles,
  };
}

// Extracts text, splits the application export into sections, and measures resume layout.
/** @param {string} filePath */
export async function pdfToText(filePath) {
  const data = new Uint8Array(await readFile(filePath));
  const task = getDocument({ data, useSystemFonts: true, verbosity: 0 });
  const doc = await task.promise;
  /** @type {Page[]} */
  const pages = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      pages.push({ n: i, ...(await readPage(await doc.getPage(i))) });
    }
  } finally {
    await task.destroy();
  }

  /** @type {Label | 'other'} */
  let current = 'other';
  for (const p of pages) {
    if (p.label) {
      current = p.label;
    }
    p.section = current;
  }
  /** @param {Label} s */
  const pick = (s) => pages.filter((p) => p.section === s);

  let segmentation = 'labels';
  let resumePages = pick('resume');
  let coverPages = pick('cover_letter');
  if (!resumePages.length && coverPages.length) {
    // Candidate uploaded the resume in the cover-letter slot.
    segmentation = 'resume_in_cover_letter';
    resumePages = coverPages;
    coverPages = [];
  } else if (!resumePages.length) {
    segmentation = 'fallback';
    resumePages = pages;
  }

  /** @param {Page[]} ps */
  const join = (ps) => clean(ps.map((p) => p.text).join('\n\n'));
  const text = join(resumePages);
  let coverLetter = join(coverPages);
  /** @param {string} s */
  const norm = (s) => s.replace(/\W+/g, '').toLowerCase().slice(0, 600);
  const coverLetterIsResume = Boolean(coverLetter) && norm(coverLetter) === norm(text);
  if (coverLetterIsResume) {
    coverLetter = '';
  }
  return {
    text,
    coverLetter,
    coverLetterIsResume,
    pages: pages.length,
    resumePages: resumePages.map((p) => p.n),
    coverLetterPages: coverPages.map((p) => p.n),
    segmentation,
    layout: layoutSignals(resumePages),
  };
}
