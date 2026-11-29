// Minimal PDF writer for test and eval fixtures: Helvetica text only, no dependencies.

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 56;
const TOP = PAGE_H - 72;
const BOTTOM = 60;

/** @type {Record<string, number>} */
const WIN_ANSI = { '•': 0x95, '–': 0x96, '—': 0x97, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '€': 0x80, '…': 0x85 };

/** @param {string} s */
function pdfString(s) {
  let out = '';
  for (const ch of s) {
    const code = WIN_ANSI[ch] ?? ch.codePointAt(0) ?? 63;
    if (ch === '(' || ch === ')' || ch === '\\') {
      out += `\\${ch}`;
    } else if (code >= 32 && code < 127) {
      out += ch;
    } else if (code < 256) {
      out += `\\${code.toString(8).padStart(3, '0')}`;
    } else {
      out += '?';
    }
  }
  return `(${out})`;
}

/**
 * @typedef {{ text: string, x: number, y: number, size?: number, bold?: boolean, color?: [number, number, number] }} PdfText
 * @param {PdfText[][]} pages Text items per page (PDF coordinates, origin bottom-left).
 * @returns {Buffer}
 */
export function makePdf(pages) {
  /** @type {string[]} */
  const objects = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((items, i) => {
    const content = items
      .map((t) => {
        const [r, g, b] = t.color ?? [0, 0, 0];
        return `BT ${r} ${g} ${b} rg /${t.bold ? 'F2' : 'F1'} ${t.size ?? 10} Tf 1 0 0 1 ${t.x} ${t.y} Tm ${pdfString(t.text)} Tj ET`;
      })
      .join('\n');
    objects[pageIds[i]] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`;
    objects[pageIds[i] + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  let out = '%PDF-1.4\n';
  /** @type {number[]} */
  const offsets = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** @param {string} text @param {number} size @param {number} width */
function wrap(text, size, width) {
  const max = Math.max(10, Math.floor(width / (size * 0.5)));
  /** @type {string[]} */
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines;
}

/**
 * Lays out simple markup onto pages. `# ` = name/title, `## ` = section heading, `- ` = bullet,
 * `!hidden ` = white text (invisible to a human reader), blank line = paragraph gap.
 * @param {string} markup
 * @param {string | null} label Attachment label printed in the header band of the first page.
 * @returns {PdfText[][]}
 */
export function layoutPages(markup, label) {
  /** @type {PdfText[][]} */
  const pages = [[]];
  let y = TOP;
  if (label) {
    pages[0].push({ text: label, x: MARGIN_X, y: PAGE_H - 28, size: 9 });
  }
  /** @param {number} h */
  const advance = (h) => {
    if (y - h < BOTTOM) {
      pages.push([]);
      y = TOP;
    }
    y -= h;
  };
  for (const raw of markup.split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      y -= 6;
      continue;
    }
    /** @type {{ size: number, bold?: boolean, indent: number, prefix: string, text: string, color?: [number, number, number] }} */
    let style = { size: 10, indent: 0, prefix: '', text: line };
    if (line.startsWith('# ')) {
      style = { size: 16, bold: true, indent: 0, prefix: '', text: line.slice(2) };
    } else if (line.startsWith('## ')) {
      style = { size: 12, bold: true, indent: 0, prefix: '', text: line.slice(3).toUpperCase() };
    } else if (line.startsWith('- ')) {
      style = { size: 10, indent: 12, prefix: '• ', text: line.slice(2) };
    } else if (line.startsWith('!hidden ')) {
      style = { size: 10, indent: 0, prefix: '', text: line.slice(8), color: [1, 1, 1] };
    }
    const width = PAGE_W - 2 * MARGIN_X - style.indent;
    wrap(style.text, style.size, width).forEach((part, i) => {
      advance(style.size * 1.4);
      pages[pages.length - 1].push({
        text: (i === 0 ? style.prefix : '') + part,
        x: MARGIN_X + style.indent + (i > 0 && style.prefix ? 8 : 0),
        y: Math.round(y),
        size: style.size,
        bold: style.bold,
        color: style.color,
      });
    });
  }
  return pages;
}

/**
 * Builds an application export like the ones ResumeSift reads: each attachment starts on a new page
 * with its label in the header band.
 * @param {{ label: string | null, markup: string }[]} attachments
 */
export function applicationPdf(attachments) {
  return makePdf(attachments.flatMap((a) => layoutPages(a.markup, a.label)));
}
