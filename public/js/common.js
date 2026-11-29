import { html } from './lib/html.js';

/** @typedef {import('../../src/types.js').Candidate} Candidate */
/** @typedef {import('../../src/types.js').DoneCandidate} DoneCandidate */
/** @typedef {import('../../src/types.js').Rubric} Rubric */
/** @typedef {import('../../src/types.js').Criterion} Criterion */
/** @typedef {import('../../src/types.js').Review} Review */
/** @typedef {import('../../src/types.js').Recommendation} Recommendation */

/**
 * Calls the JSON API and throws the server's `{ error }` message on failure.
 * Pass a string body to send JSON; Blobs/Files are sent as-is.
 * @template [T=any]
 * @param {string} path
 * @param {RequestInit} [opts]
 * @returns {Promise<T>}
 */
export async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: typeof opts.body === 'string' ? { 'content-type': 'application/json', ...opts.headers } : opts.headers,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new Error(data?.error || data || res.statusText);
  }
  return data;
}

/** @param {string} key */
export const qs = (key) => new URLSearchParams(location.search).get(key);

/** @param {unknown} err */
export const errorMessage = (err) => (err instanceof Error ? err.message : String(err));

export const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** @returns {ScrollBehavior} */
export const smoothScroll = () => (prefersReducedMotion() ? 'auto' : 'smooth');

/** @param {number} score */
export function scoreColor(score) {
  if (score >= 75) {
    return 'var(--green)';
  }
  if (score >= 55) {
    return '#2563eb';
  }
  if (score >= 40) {
    return 'var(--amber)';
  }
  return 'var(--red)';
}

/** @param {Candidate} c */
export const candName = (c) => c.profile?.name || c.file.replace(/\.pdf$/i, '');

/** @param {Candidate} c @returns {c is DoneCandidate} */
export const isDone = (c) => c.status === 'done';

/** @param {string | undefined} iso */
export const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

/** @param {Rubric} rubric @returns {(Criterion & { type: 'must_have' | 'nice_to_have' })[]} */
export function allCriteria(rubric) {
  return [
    ...rubric.must_have.map((c) => ({ ...c, type: /** @type {const} */ ('must_have') })),
    ...rubric.nice_to_have.map((c) => ({ ...c, type: /** @type {const} */ ('nice_to_have') })),
  ];
}

export const STATUS_ICON = { met: '✅', partial: '⚠️', not_met: '❌' };
/** @type {Record<Recommendation, string>} */
export const REC_LABEL = { strong_yes: 'Strong yes', yes: 'Yes', maybe: 'Maybe', no: 'No' };
export const REVIEW_LABEL = { yes: '✓ Yes', maybe: '? Maybe', no: '✕ No' };

export const runUrl = (/** @type {string} */ runId) => `/run?id=${runId}`;
export const candidateUrl = (/** @type {string} */ runId, /** @type {string} */ cid) =>
  `/candidate?run=${runId}&c=${cid}`;

// ---------- Components ----------

/** @param {{ crumbs?: { label: string, href?: string }[] }} props */
export function Header({ crumbs = [] }) {
  return html`<header class="top">
    <a href="/" class="brand"><img src="/logo.svg" alt="" width="22" height="22" />ResumeSift</a>
    <div class="crumbs">
      ${crumbs.map((c) => html`<span>/</span>${c.href ? html`<a href=${c.href}>${c.label}</a>` : html`<span>${c.label}</span>`}`)}
    </div>
    <span class="spacer"></span>
    <a href="/settings" class="settings-link" title="Settings (g s)">⚙ Settings</a>
  </header>`;
}

/** @param {{ score: number }} props */
export const ScoreBar = ({ score }) =>
  html`<div class="scorebar">
    <div class="bar"><i style=${{ width: `${score}%`, background: scoreColor(score) }}></i></div>
    <b>${Math.round(score)}</b>
  </div>`;

/** @param {{ score: number }} props */
export const ScoreRing = ({ score }) =>
  html`<div class="ring" style=${{ '--p': score, '--c': scoreColor(score) }}><span>${Math.round(score)}</span></div>`;

/** @param {{ c: Candidate }} props */
export const RecBadge = ({ c }) => {
  if (c.disqualified) {
    return html`<span class="badge dq">Disqualified</span>`;
  }
  const rec = c.evaluation?.recommendation;
  return html`<span class="badge ${rec}">${(rec && REC_LABEL[rec]) || '—'}</span>`;
};

/** @param {{ review?: Review }} props */
export const ReviewBadge = ({ review }) =>
  review?.decision
    ? html`<span class="badge review-${review.decision}" title=${review.notes || ''}
        >${REVIEW_LABEL[review.decision]}</span
      >`
    : null;

/** @param {{ scores: number[], width?: number, height?: number }} props */
export function Histogram({ scores, width = 420, height = 120 }) {
  const bins = Array(10).fill(0);
  for (const s of scores) {
    bins[Math.min(9, Math.floor(s / 10))]++;
  }
  const max = Math.max(1, ...bins);
  const bw = width / 10;
  const ch = height - 18;
  return html`<svg class="hist" viewBox="0 0 ${width} ${height}" width="100%" preserveAspectRatio="none">
    ${bins.map((n, i) => {
      const h = (n / max) * (ch - 12);
      const x = i * bw + bw / 2;
      return html`<rect x=${i * bw + 3} y=${ch - h} width=${bw - 6} height=${h} rx="3"></rect>
        ${n ? html`<text x=${x} y=${ch - h - 3} text-anchor="middle">${n}</text>` : null}
        <text x=${x} y=${height - 4} text-anchor="middle">${i * 10}-${i * 10 + 9}</text>`;
    })}
  </svg>`;
}

/** @param {{ items: string[], class?: string }} props */
export const Bullets = ({ items, class: cls = '' }) =>
  html`<ul class="bullets ${cls}">
    ${items.map((s) => html`<li>${s}</li>`)}
  </ul>`;

/** @param {{ items: string[] }} props */
export const Tags = ({ items }) => items.map((s) => html`<span class="tag">${s}</span>`);
