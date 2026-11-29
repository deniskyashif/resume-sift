export async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body && typeof opts.body === 'string' ? { 'content-type': 'application/json', ...opts.headers } : opts.headers,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error || data || res.statusText);
  return data;
}

export const qs = (k) => new URLSearchParams(location.search).get(k);
export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function scoreColor(score) {
  if (score >= 75) return 'var(--green)';
  if (score >= 55) return '#2563eb';
  if (score >= 40) return 'var(--amber)';
  return 'var(--red)';
}

export const scoreBar = (score) =>
  `<div class="scorebar"><div class="bar"><i style="width:${score}%;background:${scoreColor(score)}"></i></div><b>${Math.round(score)}</b></div>`;

export const scoreRing = (score) =>
  `<div class="ring" style="--p:${score};--c:${scoreColor(score)}"><span>${Math.round(score)}</span></div>`;

const REC_LABEL = { strong_yes: 'Strong yes', yes: 'Yes', maybe: 'Maybe', no: 'No' };
export const recBadge = (c) =>
  c.disqualified
    ? '<span class="badge dq">Disqualified</span>'
    : `<span class="badge ${c.evaluation?.recommendation}">${REC_LABEL[c.evaluation?.recommendation] || '—'}</span>`;

export const STATUS_ICON = { met: '✅', partial: '⚠️', not_met: '❌' };

export const candName = (c) => c.profile?.name || c.file.replace(/\.pdf$/i, '');

export function fmtDate(iso) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

export function header(crumbs = []) {
  const el = document.createElement('header');
  el.className = 'top';
  el.innerHTML = `<a href="/" class="brand"><img src="/logo.svg" alt="" width="22" height="22">ResumeSift</a><div class="crumbs">${crumbs
    .map((c) => `<span>/</span>${c.href ? `<a href="${c.href}">${esc(c.label)}</a>` : `<span>${esc(c.label)}</span>`}`)
    .join('')}</div>`;
  document.body.prepend(el);
}

export function allCriteria(rubric) {
  return [
    ...rubric.must_have.map((c) => ({ ...c, type: 'must_have' })),
    ...rubric.nice_to_have.map((c) => ({ ...c, type: 'nice_to_have' })),
  ];
}

export function histogram(scores, { width = 420, height = 120 } = {}) {
  const bins = Array(10).fill(0);
  for (const s of scores) bins[Math.min(9, Math.floor(s / 10))]++;
  const max = Math.max(1, ...bins);
  const bw = width / 10;
  const ch = height - 18;
  return `<svg class="hist" viewBox="0 0 ${width} ${height}" width="100%" preserveAspectRatio="none">${bins
    .map((n, i) => {
      const h = (n / max) * (ch - 12);
      return `<rect x="${i * bw + 3}" y="${ch - h}" width="${bw - 6}" height="${h}" rx="3"></rect>
        ${n ? `<text x="${i * bw + bw / 2}" y="${ch - h - 3}" text-anchor="middle">${n}</text>` : ''}
        <text x="${i * bw + bw / 2}" y="${height - 4}" text-anchor="middle">${i * 10}-${i * 10 + 9}</text>`;
    })
    .join('')}</svg>`;
}

export const REVIEW_LABEL = { yes: '✓ Yes', maybe: '? Maybe', no: '✕ No' };
export const reviewBadge = (r) => (r?.decision ? `<span class="badge review-${r.decision}" title="${esc(r.notes || '')}">${REVIEW_LABEL[r.decision]}</span>` : '');
