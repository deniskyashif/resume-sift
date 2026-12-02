import { html, useRef, useState } from './lib/html.js';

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
    return 'var(--blue)';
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

// ---------- Dialogs ----------

/**
 * @param {string} message
 * @param {{ title: string, confirmLabel: string, cancelLabel?: string, danger?: boolean }} opts
 * @returns {Promise<boolean>}
 */
function openDialog(message, { title, confirmLabel, cancelLabel, danger }) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    const heading = document.createElement('h3');
    heading.textContent = title;
    const body = document.createElement('p');
    body.textContent = message;
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    if (cancelLabel) {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = cancelLabel;
      cancel.addEventListener('click', () => dialog.close('cancel'));
      actions.append(cancel);
    }
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = danger ? 'primary danger-fill' : 'primary';
    ok.textContent = confirmLabel;
    ok.addEventListener('click', () => dialog.close('ok'));
    actions.append(ok);
    dialog.append(heading, body, actions);
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        dialog.close('cancel');
      }
    });
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok');
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
    ok.focus();
  });
}

/**
 * Styled replacement for `alert()`.
 * @param {string} message
 * @param {string} [title]
 */
export const showAlert = (message, title = 'Something went wrong') =>
  openDialog(message, { title, confirmLabel: 'OK' }).then(() => {});

/**
 * Styled replacement for `confirm()`; resolves true when confirmed.
 * @param {string} message
 * @param {{ title?: string, confirmLabel?: string, danger?: boolean }} [opts]
 */
export const showConfirm = (message, { title = 'Are you sure?', confirmLabel = 'Confirm', danger = false } = {}) =>
  openDialog(message, { title, confirmLabel, cancelLabel: 'Cancel', danger });

/**
 * Brief message at the bottom of the screen with an optional action, e.g. Undo.
 * Resolves true if the action was clicked before the toast timed out.
 * @param {string} message
 * @param {{ action?: string, timeout?: number }} [opts]
 * @returns {Promise<boolean>}
 */
export function showToast(message, { action, timeout = 6000 } = {}) {
  return new Promise((resolve) => {
    let host = document.getElementById('toasts');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toasts';
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
      document.body.append(host);
    }
    const toast = document.createElement('div');
    toast.className = 'toast';
    const text = document.createElement('span');
    text.textContent = message;
    toast.append(text);
    let clicked = false;
    const done = () => {
      clearTimeout(timer);
      toast.remove();
      resolve(clicked);
    };
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = action;
      btn.addEventListener('click', () => {
        clicked = true;
        done();
      });
      toast.append(btn);
    }
    host.append(toast);
    const timer = setTimeout(done, timeout);
  });
}

// ---------- Components ----------

/** @param {{ crumbs?: { label: string, href?: string }[] }} props */
export function Header({ crumbs = [] }) {
  return html`<header class="top">
    <a href="/" class="brand"><img src="/logo.svg" alt="" width="22" height="22" />ResumeSift</a>
    <div class="crumbs">
      ${crumbs.map((c) => html`<span>/</span>${c.href ? html`<a href=${c.href}>${c.label}</a>` : html`<span>${c.label}</span>`}`)}
    </div>
    <span class="spacer"></span>
    <a href="/how-it-works" class="settings-link" title="How it works (g h)">? How it works</a>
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

// A "no" verdict despite a fit score at or above this is flagged, since the two disagree.
export const CONFLICT_FIT = 60;

/**
 * Why a candidate rated "no" has a high fit score, or null when there is no conflict.
 * @param {Rubric | null} rubric
 * @param {Candidate} c
 */
export function verdictConflict(rubric, c) {
  if (!isDone(c) || c.disqualified || c.evaluation.recommendation !== 'no' || c.fitScore < CONFLICT_FIT) {
    return null;
  }
  const missed = (rubric?.must_have || []).filter(
    (r) => (r.weight ?? 1) >= 3 && c.evaluation.criteria.find((e) => e.id === r.id)?.status !== 'met',
  );
  const notMet = missed.filter((r) => c.evaluation.criteria.find((e) => e.id === r.id)?.status !== 'partial');
  if (notMet.length) {
    return `Fit score ${c.fitScore}, but a critical must-have is not met: ${notMet.map((r) => r.description).join('; ')}. Any critical must-have not met caps the verdict at No.`;
  }
  if (missed.length >= 2) {
    return `Fit score ${c.fitScore}, but ${missed.length} critical must-haves are only partly met.`;
  }
  return `Fit score ${c.fitScore}, but the AI judged the candidate a No overall (e.g. career mainly in a different function or too junior). Check its summary.`;
}

/**
 * Explains a recommendation the code lowered from the model's, or null when it was kept.
 * @param {Rubric | null} rubric
 * @param {DoneCandidate} c
 */
export function capReason(rubric, c) {
  const e = c.evaluation;
  if (!e.llm_recommendation || e.llm_recommendation === e.recommendation) {
    return null;
  }
  const status = (/** @type {Criterion} */ r) => e.criteria.find((x) => x.id === r.id)?.status ?? 'not_met';
  const must = rubric?.must_have || [];
  const critical = must.filter((r) => (r.weight ?? 1) >= 3);
  let why = 'not every must-have is met';
  if (critical.some((r) => status(r) === 'not_met')) {
    why = `critical must-have not met: ${critical
      .filter((r) => status(r) === 'not_met')
      .map((r) => r.description)
      .join('; ')}`;
  } else if (critical.filter((r) => status(r) === 'partial').length >= 2) {
    why = 'two or more critical must-haves are only partly met';
  }
  return `The AI suggested ${REC_LABEL[e.llm_recommendation]}; lowered to ${REC_LABEL[e.recommendation]} because ${why}.`;
}

/** @param {number} n */
export const fmtTokens = (n) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n));

/** @param {number | null | undefined} cost */
export const fmtCost = (cost) => (cost == null ? '' : cost < 0.01 && cost > 0 ? '< 0.01' : cost.toFixed(2));

/**
 * A short "X calls · Y in / Z out tokens · ≈ cost" line.
 * @param {{ calls: number, inputTokens: number, outputTokens: number }} u
 * @param {number | null} cost
 */
export const usageLine = (u, cost) =>
  `${u.calls} model call${u.calls === 1 ? '' : 's'} · ${fmtTokens(u.inputTokens)} input / ${fmtTokens(u.outputTokens)} output tokens${cost == null ? '' : ` · ≈ ${fmtCost(cost)}`}`;

/** @param {{ onFiles: (files: File[]) => void, count: number }} props */
export function Dropzone({ onFiles, count }) {
  const [over, setOver] = useState(false);
  const input = useRef(/** @type {HTMLInputElement | null} */ (null));
  /** @param {FileList | null | undefined} list */
  const pick = (list) => onFiles([...(list || [])].filter((f) => f.name.toLowerCase().endsWith('.pdf')));
  return html`
    <div
      class="dropzone ${over ? 'over' : ''}"
      onClick=${() => input.current?.click()}
      onDragOver=${(/** @type {DragEvent} */ e) => (e.preventDefault(), setOver(true))}
      onDragLeave=${() => setOver(false)}
      onDrop=${(/** @type {DragEvent} */ e) => {
        e.preventDefault();
        setOver(false);
        pick(e.dataTransfer?.files);
      }}
    >
      Drop PDF files here or click to choose
      <input
        type="file"
        ref=${input}
        accept="application/pdf"
        multiple
        hidden
        onChange=${(/** @type {Event} */ e) => pick(/** @type {HTMLInputElement} */ (e.currentTarget).files)}
      />
    </div>
    <div class="small muted" style="margin-top:6px">${count ? `${count} PDF file(s) selected` : ''}</div>
  `;
}

/**
 * Uploads PDFs into a new upload folder and returns its id.
 * @param {File[]} files
 * @param {(msg: string) => void} onStatus
 */
export async function uploadFiles(files, onStatus) {
  const { uploadId } = await api('/api/uploads', { method: 'POST' });
  for (const [i, f] of files.entries()) {
    onStatus(`Uploading ${i + 1}/${files.length}…`);
    await api(`/api/uploads/${uploadId}/${encodeURIComponent(f.name)}`, { method: 'PUT', body: f });
  }
  return uploadId;
}
