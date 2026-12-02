import { html, render, useCallback, useEffect, useMemo, useRef, useState } from './lib/html.js';
import {
  api,
  qs,
  errorMessage,
  Header,
  ScoreBar,
  RecBadge,
  ReviewBadge,
  Histogram,
  Dropzone,
  candName,
  isDone,
  fmtDate,
  candidateUrl,
  verdictConflict,
  uploadFiles,
  usageLine,
  REVIEW_LABEL,
  showAlert,
  showConfirm,
  showToast,
} from './common.js';
import { useKeys, useRowCursor, focusInput, pageScroll } from './keys.js';

/** @typedef {import('../../src/types.js').RunDetails} RunDetails */
/** @typedef {import('../../src/types.js').Progress} Progress */
/** @typedef {import('../../src/types.js').Rubric} Rubric */
/** @typedef {import('../../src/types.js').Criterion} Criterion */
/** @typedef {import('../../src/types.js').Candidate} Candidate */
/** @typedef {import('../../src/types.js').DoneCandidate} DoneCandidate */
/** @typedef {import('../../src/types.js').Reviews} Reviews */
/** @typedef {import('../../src/types.js').ReviewDecision} ReviewDecision */
/** @typedef {import('../../src/types.js').Estimate} Estimate */
/** @typedef {'running' | 'stopping' | 'cancelling' | 'starting' | 'stopped' | 'restart'} ToggleState */
/** @typedef {'must_have' | 'nice_to_have' | 'dealbreakers'} RubricSection */

const id = qs('id') || '';
const MAX_COMPARE = 4;
const TABS = [
  { key: 'ranking', label: 'Ranking' },
  { key: 'rubric', label: 'Rubric' },
  { key: 'job', label: 'Job description' },
];
const STAGES = {
  rubric: 'Building rubric',
  review: 'Review rubric',
  analyze: 'Analyzing resumes',
  rerank: 'Comparing close candidates',
  done: 'Complete',
  error: 'Failed',
  stopped: 'Paused',
  cancelled: 'Cancelled',
};
const FINISHED = ['done', 'error', 'stopped', 'cancelled', 'review'];
const NOTIFY_KEY = 'notifyWhenDone';
/** @type {Record<string, string>} */
const FINISH_MESSAGE = {
  done: 'Analysis complete',
  review: 'Rubric ready for review',
  error: 'Analysis failed',
};

/**
 * Tells the user a run needs attention when they are looking at another tab.
 * @param {string} stage
 */
function notifyFinished(stage) {
  const msg = FINISH_MESSAGE[stage];
  if (!msg || !document.hidden) {
    return;
  }
  const prefix = `● ${msg} · `;
  const original = document.title.replace(/^● [^·]+ · /, '');
  document.title = prefix + original;
  // The page title is rewritten on every reload, so keep the marker until the tab is looked at.
  const keep = new MutationObserver(() => {
    if (!document.title.startsWith(prefix)) {
      document.title = prefix + document.title;
    }
  });
  const titleEl = document.querySelector('title');
  if (titleEl) {
    keep.observe(titleEl, { childList: true });
  }
  addEventListener(
    'visibilitychange',
    () => {
      keep.disconnect();
      document.title = document.title.replace(prefix, '');
    },
    { once: true },
  );
  if (localStorage.getItem(NOTIFY_KEY) === '1' && 'Notification' in window && Notification.permission === 'granted') {
    new Notification(`ResumeSift: ${msg}`, { body: original.replace(/ – ResumeSift$/, '') });
  }
}

/** Opt-in toggle for a desktop notification when the run finishes. */
function NotifyToggle() {
  const supported = 'Notification' in window;
  const [on, setOn] = useState(
    () => supported && localStorage.getItem(NOTIFY_KEY) === '1' && Notification.permission === 'granted',
  );
  if (!supported || Notification.permission === 'denied') {
    return null;
  }
  async function toggle() {
    if (on) {
      localStorage.removeItem(NOTIFY_KEY);
      setOn(false);
      return;
    }
    if ((await Notification.requestPermission()) === 'granted') {
      localStorage.setItem(NOTIFY_KEY, '1');
      setOn(true);
    }
  }
  return html`<label class="check small">
    <input type="checkbox" checked=${on} onChange=${toggle} />
    Notify me when done
  </label>`;
}

// ---------- Data ----------

/** Loads the run and follows its live progress over SSE while it is running. */
function useRun() {
  const [data, setData] = useState(/** @type {RunDetails | null} */ (null));
  const [live, setLive] = useState(/** @type {Progress | null} */ (null));
  const es = useRef(/** @type {EventSource | null} */ (null));

  const load = useCallback(async () => {
    const d = await api(`/api/runs/${id}`);
    setData(d);
    return d;
  }, []);

  const unwatch = useCallback(() => {
    es.current?.close();
    es.current = null;
  }, []);

  const watch = useCallback(() => {
    unwatch();
    const source = (es.current = new EventSource(`/api/runs/${id}/events`));
    let lastReload = 0;
    source.onmessage = async (e) => {
      /** @type {Progress} */
      const p = JSON.parse(e.data);
      if (p.stage === 'idle') {
        return source.close();
      }
      setLive(p);
      if (FINISHED.includes(p.stage)) {
        source.close();
        notifyFinished(p.stage);
        await load();
        if (p.stage === 'done' || p.stage === 'error') {
          setTimeout(() => setLive(null), 2500);
        } else {
          setLive(null);
        }
      } else if (Date.now() - lastReload > 4000) {
        lastReload = Date.now();
        load();
      }
    };
    source.onerror = () => source.close();
  }, [load, unwatch]);

  useEffect(() => {
    const start = () => load().then((d) => d.meta.status === 'running' && watch());
    start();
    /** @param {PageTransitionEvent} e */
    const onShow = (e) => e.persisted && start();
    addEventListener('pagehide', unwatch);
    addEventListener('pageshow', onShow);
    return () => {
      unwatch();
      removeEventListener('pagehide', unwatch);
      removeEventListener('pageshow', onShow);
    };
  }, []);

  return { data, live, load, watch };
}

// ---------- Header & controls ----------

/** @type {Record<ToggleState, { label: string, title: string, cls: string, disabled?: boolean, dot?: boolean }>} */
const TOGGLE = {
  running: { label: 'Pause', title: 'Analysis is running — click to pause (s)', cls: 'is-running', dot: true },
  stopping: { label: 'Pausing…', title: 'Finishing in-flight resumes', cls: 'is-busy', disabled: true, dot: true },
  cancelling: { label: 'Cancelling…', title: 'Cancelling the run', cls: 'is-busy', disabled: true, dot: true },
  starting: { label: 'Starting…', title: 'Starting analysis', cls: 'is-busy', disabled: true, dot: true },
  stopped: { label: '▶ Resume', title: 'Analysis is paused — click to resume (r)', cls: 'primary' },
  restart: {
    label: '↻ Restart',
    title: 'Rubric changed — re-evaluate all candidates from the beginning (r)',
    cls: 'primary',
  },
};

/** @param {{ state: ToggleState | null, onClick: () => void }} props */
function RunToggle({ state, onClick }) {
  const s = state && TOGGLE[state];
  if (!s) {
    return null;
  }
  return html`<button id="run-toggle" class=${s.cls} disabled=${!!s.disabled} title=${s.title} onClick=${onClick}>
    ${s.dot && html`<span class="dot"></span>`}${s.label}
  </button>`;
}

/**
 * One line describing an estimate, e.g. for the review banner or a confirmation.
 * @param {Estimate} e
 */
function estimateLine(e) {
  if (!e.calls) {
    return 'No model calls needed: every result is already cached.';
  }
  const parts = [`${e.files} resume(s) to analyze`];
  if (e.cached) {
    parts.push(`${e.cached} already cached`);
  }
  if (e.ocrPages) {
    parts.push(`${e.ocrPages} scanned page(s) to read with OCR`);
  }
  return `Estimated: about ${usageLine(e, e.cost)} (${parts.join(', ')}).`;
}

/**
 * Estimates the time left from how fast resumes have been finishing since the panel started watching.
 * @param {Progress | null} p
 */
function useEta(p) {
  const start = useRef(/** @type {{ t: number, done: number } | null} */ (null));
  if (!p || p.stage !== 'analyze') {
    start.current = null;
    return '';
  }
  if (!start.current || p.done < start.current.done) {
    start.current = { t: Date.now(), done: p.done };
    return '';
  }
  const finished = p.done - start.current.done;
  if (finished < 3) {
    return '';
  }
  const mins = Math.ceil((((Date.now() - start.current.t) / finished) * (p.total - p.done)) / 60000);
  return mins <= 1 ? 'about a minute left' : `about ${mins} min left`;
}

/** @param {{ data: RunDetails, live: Progress | null, approving: boolean, estimate: Estimate | null, onApprove: () => void, onReview: () => void }} props */
function ProgressPanel({ data, live, approving, estimate, onApprove, onReview }) {
  const { meta, results } = data;
  const eta = useEta(live || (meta.status === 'running' ? data.progress : null));
  let stage, count, pct, msg;
  let busy = false;
  if (meta.status === 'review') {
    const ready = !!data.rubric;
    return html`<section class="panel review-banner">
      <div>
        <b>⏸ Waiting for your approval</b>
        <div class="small muted">
          ${
            ready
              ? `Evaluation hasn't started yet. Review the rubric, edit it if needed, then approve to analyze ${meta.total} resumes.`
              : 'Generating the rubric…'
          }
        </div>
        ${
          estimate &&
          html`<div
            class="small muted"
            title="Approximate: actual usage depends on the model's answers. Reasoning models also bill hidden reasoning tokens. Set prices in Settings to see a cost."
          >
            ${estimateLine(estimate)}
          </div>`
        }
      </div>
      <div class="spacer"></div>
      <button onClick=${onReview} disabled=${!ready}>Review rubric ↓</button>
      <button class="primary" disabled=${!ready || approving} onClick=${onApprove}>
        ${approving ? 'Starting…' : '✓ Approve & start evaluation'}
      </button>
    </section>`;
  }
  if (meta.status === 'stopped' || meta.status === 'cancelled') {
    const done = results.candidates.filter(isDone).length;
    stage = meta.status === 'cancelled' ? 'Cancelled' : meta.interrupted ? 'Paused (server restarted)' : 'Paused';
    count = `${done}/${meta.total}`;
    pct = (done / meta.total) * 95;
    msg =
      meta.status === 'cancelled'
        ? 'This run was cancelled. Finished results are kept; edit the rubric to re-score them.'
        : meta.rubricChanged
          ? 'Rubric changed — Restart re-evaluates every candidate from the beginning with the new rubric.'
          : 'Resume to analyze the remaining resumes. Finished ones are kept. Editing the rubric will restart evaluation from the beginning.';
  } else {
    const p = live || (meta.status === 'running' ? data.progress : null);
    if (!p || p.stage === 'idle') {
      return null;
    }
    stage = STAGES[p.stage] || p.stage;
    count = `${p.done}/${p.total}${p.failed ? ` · ${p.failed} failed` : ''}`;
    pct = p.stage === 'done' ? 100 : (p.done / p.total) * (p.stage === 'rerank' ? 100 : 95);
    msg = p.message || '';
    if (p.stage === 'rubric') {
      busy = true;
      count = '';
      msg = msg || 'Generating the rubric from the job description…';
    }
  }
  return html`<section class="panel" role="status" aria-live="polite">
    <div class="row">
      <b>${stage}</b><span class="spacer"></span>${eta && html`<span class="muted small">${eta} ·</span>`}
      <span class="muted">${count}</span>
    </div>
    <div class=${busy ? 'progress indeterminate' : 'progress'} style="margin:10px 0">
      <i style=${busy ? null : { width: `${pct}%` }}></i>
    </div>
    <div class="small muted">${msg}</div>
  </section>`;
}

/** @param {{ data: RunDetails }} props */
function Stats({ data }) {
  const cs = data.results.candidates;
  const done = cs.filter(isDone);
  const ok = done.filter((c) => !c.disqualified);
  const strong = ok.filter((c) => ['strong_yes', 'yes'].includes(c.evaluation.recommendation));
  const avg = ok.length ? ok.reduce((s, c) => s + c.score, 0) / ok.length : 0;
  return html`<div class="grid cols-4">
    <div class="panel stat">
      <div class="l">Analyzed</div>
      <div class="v">${done.length}<span class="muted" style="font-size:16px"> / ${data.meta.total}</span></div>
      <div class="small muted">${cs.length - done.length} failed · ${done.length - ok.length} disqualified</div>
    </div>
    <div class="panel stat">
      <div class="l">Recommended</div>
      <div class="v" style="color:var(--green)">${strong.length}</div>
      <div class="small muted">${ok.filter((c) => c.evaluation.recommendation === 'strong_yes').length} strong yes</div>
    </div>
    <div class="panel stat">
      <div class="l">Average score</div>
      <div class="v">${avg.toFixed(1)}</div>
      <div class="small muted">Top: ${ok.length ? Math.max(...ok.map((c) => c.score)).toFixed(1) : '—'}</div>
    </div>
    <div class="panel stat" style="padding:10px 14px">
      <div class="l">Score distribution</div>
      <${Histogram} scores=${ok.map((c) => c.score)} height=${80} />
    </div>
  </div>`;
}

// ---------- Ranking ----------

/** @typedef {{ q: string, min: number, rec: string, review: string, hideDq: boolean, showErrors: boolean }} Filters */
/** @type {Filters} */
const DEFAULT_FILTERS = { q: '', min: 0, rec: '', review: '', hideDq: true, showErrors: false };
const DEFAULT_SORT = { key: 'rank', asc: true };

// The ranking view (tab, filters, sort) lives in the URL so Back from a candidate returns to it.
function readView() {
  const p = new URLSearchParams(location.search);
  const tab = TABS.findIndex((t) => t.key === p.get('tab'));
  /** @type {Filters} */
  const filters = {
    q: p.get('q') || '',
    min: Number(p.get('min')) || 0,
    rec: p.get('rec') || '',
    review: p.get('review') || '',
    hideDq: p.get('dq') !== '1',
    showErrors: p.get('failed') === '1',
  };
  const sortKey = p.get('sort') || '';
  const sort = sortKey in SORTERS ? { key: sortKey, asc: p.get('dir') !== 'desc' } : DEFAULT_SORT;
  return { tab: Math.max(0, tab), filters, sort };
}

/**
 * @param {number} tab
 * @param {Filters} f
 * @param {{ key: string, asc: boolean }} sort
 */
function writeView(tab, f, sort) {
  const p = new URLSearchParams({ id });
  /** @type {[string, string | false][]} */
  const entries = [
    ['tab', tab > 0 && TABS[tab].key],
    ['q', f.q],
    ['min', f.min > 0 && String(f.min)],
    ['rec', f.rec],
    ['review', f.review],
    ['dq', !f.hideDq && '1'],
    ['failed', f.showErrors && '1'],
    ['sort', sort.key !== DEFAULT_SORT.key && sort.key],
    ['dir', sort.key !== DEFAULT_SORT.key && !sort.asc && 'desc'],
  ];
  for (const [k, v] of entries) {
    if (v) {
      p.set(k, v);
    }
  }
  const url = `${location.pathname}?${p}`;
  if (url !== location.pathname + location.search) {
    history.replaceState(history.state, '', url);
  }
}
/** @type {Record<string, number>} */
const REC_ORDER = { strong_yes: 0, yes: 1, maybe: 2, no: 3 };
/** @type {Record<string, number>} */
const REVIEW_ORDER = { yes: 3, maybe: 2, no: 1 };

/** @type {Record<string, (c: DoneCandidate, reviews: Reviews) => number | string>} */
const SORTERS = {
  rank: (c) => c.rank ?? 1e9,
  name: (c) => candName(c).toLowerCase(),
  score: (c) => c.score ?? -1,
  must: (c) => c.mustMet + c.mustPartial / 2,
  review: (c, reviews) => -(REVIEW_ORDER[reviews[c.id]?.decision ?? ''] ?? 0),
};

/**
 * @param {Candidate[]} candidates
 * @param {Reviews} reviews
 * @param {Filters} f
 * @param {Rubric | null} rubric
 */
function filterCandidates(candidates, reviews, f, rubric) {
  const q = f.q.trim().toLowerCase();
  return candidates.filter((c) => {
    if (!isDone(c)) {
      return f.showErrors;
    }
    if (f.hideDq && c.disqualified) {
      return false;
    }
    if (c.score < f.min) {
      return false;
    }
    if (f.review && !f.review.split(',').includes(reviews[c.id]?.decision || 'none')) {
      return false;
    }
    if (f.rec === 'conflict') {
      if (!verdictConflict(rubric, c)) {
        return false;
      }
    } else if (f.rec && REC_ORDER[c.evaluation.recommendation] > REC_ORDER[f.rec]) {
      return false;
    }
    if (q) {
      const p = c.profile;
      const hay = [
        candName(c),
        p.headline,
        p.current_role,
        p.current_company,
        p.location,
        ...p.skills,
        c.file,
        reviews[c.id]?.notes || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!q.split(/\s+/).every((t) => hay.includes(t))) {
        return false;
      }
    }
    return true;
  });
}

/** @param {{ filters: Filters, setFilters: (f: Filters) => void, searchRef: any, hiddenDq: number }} props */
function FilterBar({ filters, setFilters, searchRef, hiddenDq }) {
  /** @param {keyof Filters} key @param {(el: HTMLInputElement) => any} [get] */
  const bind =
    (key, get = (el) => el.value) =>
    (/** @type {Event} */ e) =>
      setFilters({ ...filters, [key]: get(/** @type {HTMLInputElement} */ (e.currentTarget)) });
  return html`
    <input
      type="search"
      ref=${searchRef}
      placeholder="Search name, role, skills…"
      aria-label="Search candidates"
      style="max-width:320px"
      value=${filters.q}
      onInput=${bind('q')}
    />
    <label class="check"
      >Min score
      <input
        type="number"
        min="0"
        max="100"
        style="width:72px"
        value=${filters.min}
        onInput=${bind('min', (el) => Number(el.value) || 0)}
    /></label>
    <select style="width:auto" aria-label="Filter by AI verdict" value=${filters.rec} onInput=${bind('rec')}>
      <option value="">All recommendations</option>
      <option value="strong_yes">Strong yes</option>
      <option value="yes">Yes +</option>
      <option value="maybe">Maybe +</option>
      <option value="conflict">⚑ High fit but rated No</option>
    </select>
    <select style="width:auto" aria-label="Filter by your review" value=${filters.review} onInput=${bind('review')}>
      <option value="">All reviews</option>
      <option value="yes">My review: Yes</option>
      <option value="maybe">My review: Maybe</option>
      <option value="no">My review: No</option>
      <option value="yes,maybe">My review: Yes + Maybe</option>
      <option value="none">Not reviewed yet</option>
    </select>
    <label class="check"
      ><input type="checkbox" checked=${filters.hideDq} onInput=${bind('hideDq', (el) => el.checked)} /> Hide
      disqualified${filters.hideDq && hiddenDq > 0 ? ` (${hiddenDq})` : ''}</label
    >
    <label class="check"
      ><input type="checkbox" checked=${filters.showErrors} onInput=${bind('showErrors', (el) => el.checked)} /> Show
      failed</label
    >
  `;
}

/** @param {{ c: Candidate }} props */
const FailedRow = ({ c }) =>
  html`<tr class="dq">
    <td></td>
    <td>—</td>
    <td colspan="5">
      <b>${c.file}</b>${' '}
      <span class="small" style="color:var(--red)"
        >${c.error}${(c.attempts ?? 0) >= 2 ? ` · skipped after ${c.attempts} attempts` : ''}</span
      >
    </td>
  </tr>`;

/** @param {{ c: DoneCandidate, conflict: string | null, review: import('../../src/types.js').Review | undefined, selected: boolean, current: boolean, onSelect: (id: string, on: boolean) => void }} props */
function CandidateRow({ c, conflict, review, selected, current, onSelect }) {
  const p = c.profile;
  const role = [p.current_role, p.current_company].filter(Boolean).join(' @ ') || p.headline;
  const meta = [role, p.location, p.total_years_experience ? `${p.total_years_experience}y exp` : '']
    .filter(Boolean)
    .join(' · ');
  const sub = [
    c.fitScore != null ? `fit ${Math.round(c.fitScore)}` : '',
    c.presentationScore != null ? `pres ${c.presentationScore}/10` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const brief = c.evaluation.brief;
  return html`<tr data-id=${c.id} class="${c.disqualified ? 'dq' : ''} ${current ? 'kb-cur' : ''}">
    <td>
      <input
        type="checkbox"
        aria-label=${`Select ${candName(c)}`}
        checked=${selected}
        onChange=${(/** @type {Event} */ e) => onSelect(c.id, /** @type {HTMLInputElement} */ (e.currentTarget).checked)}
      />
    </td>
    <td class="nowrap">
      <b>${c.rank}</b>${
        (c.tieBreak || c.llmRank) &&
        html` <span
          title=${c.tieBreak ? `Close score: order set by side-by-side comparison. ${c.tieBreak.rationale}` : 'Refined by side-by-side comparison'}
          class="small"
          >≈</span
        >`
      }
    </td>
    <td class="cand-cell">
      <a href=${candidateUrl(id, c.id)}><b>${candName(c)}</b></a>
      <div class="small muted clamp-1" title=${meta}>${meta}</div>
      ${brief && html`<div class="small clamp-2 brief" title=${brief}>${brief}</div>`}
    </td>
    <td class="nowrap">
      <${ScoreBar}
        score=${c.score}
      />${sub && html`<div class="small muted" title=${c.presentation?.summary || ''}>${sub}</div>`}
    </td>
    <td class="nowrap">
      <b>${c.mustMet}</b
      ><span class="muted">/${c.mustTotal}</span
      >${c.mustPartial > 0 && html`<div class="small muted">+${c.mustPartial} partial</div>`}
    </td>
    <td><${RecBadge} c=${c} />${conflict && html` <span class="conflict-flag" title=${conflict}>⚑</span>`}</td>
    <td class="review-cell">
      ${review?.decision ? html`<${ReviewBadge} review=${review} />` : html`<span class="small muted">—</span>`}
      ${review?.notes?.trim() && html`<div class="small clamp-2" title=${review.notes}>📝 ${review.notes}</div>`}
    </td>
  </tr>`;
}

/**
 * @param {{ data: RunDetails, rows: Candidate[], sort: { key: string, asc: boolean }, onSort: (key: string) => void,
 *   selected: Set<string>, onSelect: (id: string, on: boolean) => void, onSelectAll: (on: boolean) => void,
 *   cur: string | null, onClearFilters: () => void }} props
 */
function CandidateTable({ data, rows, sort, onSort, selected, onSelect, onSelectAll, cur, onClearFilters }) {
  if (!rows.length) {
    return html`<div class="empty">
      ${
        data.results.candidates.length
          ? html`No candidates match the filters.${' '}
              <button type="button" onClick=${onClearFilters}>Clear filters</button>`
          : 'Results will appear here as resumes are analyzed.'
      }
    </div>`;
  }
  /** @param {string} key @param {string} label */
  const th = (key, label) =>
    html`<th
      class=${sort.key === key ? `sorted ${sort.asc ? 'asc' : ''}` : ''}
      aria-sort=${sort.key === key ? (sort.asc ? 'ascending' : 'descending') : 'none'}
    >
      <button type="button" class="th-sort" onClick=${() => onSort(key)}>${label}</button>
    </th>`;
  const w = data.meta.presentationWeight ?? 0;
  const done = rows.filter(isDone);
  const allSelected = done.length > 0 && done.every((c) => selected.has(c.id));
  const margin = data.meta.tieMargin;
  return html`
    <table class="cand-table">
      <thead>
        <tr>
          <th>
            <input
              type="checkbox"
              title="Select all shown"
              aria-label="Select all shown candidates"
              checked=${allSelected}
              onChange=${(/** @type {Event} */ e) => onSelectAll(/** @type {HTMLInputElement} */ (e.currentTarget).checked)}
            />
          </th>
          ${th('rank', '#')}${th('name', 'Candidate')}${th('score', 'Score')}${th('must', 'Must-haves')}
          <th>AI verdict</th>
          ${th('review', 'Your review')}
        </tr>
      </thead>
      <tbody>
        ${rows.map((c) =>
          isDone(c)
            ? html`<${CandidateRow}
                key=${c.id}
                c=${c}
                conflict=${verdictConflict(data.rubric, c)}
                review=${data.reviews[c.id]}
                selected=${selected.has(c.id)}
                current=${cur === c.id}
                onSelect=${onSelect}
              />`
            : html`<${FailedRow} key=${c.id} c=${c} />`,
        )}
      </tbody>
    </table>
    <details class="legend small muted">
      <summary>${rows.length} candidate(s) shown · How to read this table</summary>
      <ul>
        <li><b>Score</b> = ${Math.round((1 - w) * 100)}% job fit + ${Math.round(w * 100)}% resume presentation.</li>
        <li>
          <b>≈</b>${' '}
          ${
            margin == null
              ? 'order refined by side-by-side comparison of the top qualified candidates not rated No.'
              : `close score (within ${margin} points of another candidate); the order was set by a side-by-side comparison. It is not a quality mark.`
          }
        </li>
        <li><b>⚑</b> high fit score but the AI rated the candidate No. Worth a second look.</li>
        <li><b>Your review</b> is your own Yes/Maybe/No decision, kept separate from the AI verdict.</li>
      </ul>
    </details>
  `;
}

/**
 * Applies a review decision to the selected candidates.
 * @param {{ count: number, busy: boolean, canCompare: boolean, onDecide: (d: ReviewDecision | null) => void, onCompare: () => void, onClear: () => void }} props
 */
function BulkBar({ count, busy, canCompare, onDecide, onCompare, onClear }) {
  return html`<div class="bulk-bar">
    <b>${count} selected</b>
    <span class="muted small">Mark as</span>
    ${Object.entries(REVIEW_LABEL).map(
      ([k, label]) =>
        html`<button
          type="button"
          class="review-${k}"
          disabled=${busy}
          title=${`Key: ${k[0]}`}
          onClick=${() => onDecide(/** @type {ReviewDecision} */ (k))}
        >
          ${label}
        </button>`,
    )}
    <button type="button" disabled=${busy} onClick=${() => onDecide(null)}>Clear decision</button>
    <span class="spacer"></span>
    <button
      class="primary"
      disabled=${!canCompare}
      title=${canCompare ? 'Key: c' : `Select 2-${MAX_COMPARE} candidates to compare`}
      onClick=${onCompare}
    >
      Compare (${count})
    </button>
    <button type="button" onClick=${onClear}>Deselect</button>
  </div>`;
}

/**
 * Adds resumes to a finished or paused run, by upload or by scanning its folder.
 * @param {{ folder: string, onDone: (msg: string) => void, onCancel: () => void }} props
 */
function AddResumes({ folder, onDone, onCancel }) {
  const [files, setFiles] = useState(/** @type {File[]} */ ([]));
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  /** @param {boolean} upload */
  async function add(upload) {
    setBusy(true);
    try {
      const uploadId = upload ? await uploadFiles(files, setStatus) : undefined;
      setStatus('Adding…');
      const { added, duplicates } = await api(`/api/runs/${id}/files`, {
        method: 'POST',
        body: JSON.stringify({ uploadId }),
      });
      const dup = duplicates ? ` ${duplicates} duplicate(s) of resumes already in this analysis were skipped.` : '';
      onDone(added ? `Added ${added} resume(s).${dup}` : `No new resumes found.${dup}`);
    } catch (err) {
      setStatus(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return html`<section class="panel">
    <div class="row">
      <h2 style="margin:0">Add resumes</h2>
      <span class="spacer"></span>
      <button type="button" onClick=${onCancel}>Close</button>
    </div>
    <p class="small muted">
      New resumes are scored with the current rubric; existing results are kept. Resumes already in this analysis are
      skipped.
    </p>
    <${Dropzone} onFiles=${setFiles} count=${files.length} />
    <div class="row" style="margin-top:12px">
      <button class="primary" disabled=${busy || !files.length} onClick=${() => add(true)}>Upload & analyze</button>
      <button disabled=${busy} title=${folder} onClick=${() => add(false)}>Check the folder for new PDFs</button>
      <span class="small muted">${status}</span>
    </div>
  </section>`;
}

// ---------- Rubric ----------

/** @param {RunDetails} data */
function criterionStats(data) {
  /** @type {Record<string, { met: number, partial: number, total: number }>} */
  const out = {};
  for (const c of data.results.candidates) {
    if (!isDone(c)) {
      continue;
    }
    for (const e of c.evaluation.criteria) {
      const s = (out[e.id] ??= { met: 0, partial: 0, total: 0 });
      s.total++;
      if (e.status === 'met') {
        s.met++;
      }
      if (e.status === 'partial') {
        s.partial++;
      }
    }
  }
  return out;
}

/** @param {{ data: RunDetails, rubric: Rubric }} props */
function RubricView({ data, rubric }) {
  const stats = useMemo(() => criterionStats(data), [data]);
  /** @param {Criterion[]} items @param {boolean} showWeight */
  const list = (items, showWeight) =>
    items.length
      ? items.map((c) => {
          const s = stats[c.id];
          return html`<div class="crit">
            <div class="icon" aria-hidden="true">•</div>
            <div>
              <b>${c.description}</b>
              <div class="weight" title=${`ID: ${c.id}`}>
                ${showWeight && c.weight ? `${WEIGHT_LABEL[c.weight]}` : ''}${
                  s && s.total
                    ? html`${showWeight ? ' · ' : ''}met by ${s.met} of
                        ${s.total}${s.partial ? ` (+${s.partial} partial)` : ''}
                        <span class="met-bar" aria-hidden="true"
                          ><i style=${{ width: `${Math.round(((s.met + s.partial / 2) / s.total) * 100)}%` }}></i
                        ></span>`
                    : ''
                }
              </div>
            </div>
          </div>`;
        })
      : html`<div class="muted">None</div>`;
  return html`
    <p><b>${rubric.title}</b> — ${rubric.summary}</p>
    <div class="grid cols-2">
      <div>
        <h3>Must have</h3>
        ${list(rubric.must_have, true)}
      </div>
      <div>
        <h3>Nice to have</h3>
        ${list(rubric.nice_to_have, true)}
        <h3 style="margin-top:20px">Dealbreakers</h3>
        ${list(rubric.dealbreakers, false)}
      </div>
    </div>
  `;
}

const WEIGHT_LABEL = ['', 'Minor', 'Important', 'Critical'];

/** @param {{ rubric: Rubric, onChange: (r: Rubric) => void }} props */
function RubricEditor({ rubric, onChange }) {
  /** @param {RubricSection} key @param {number} i @param {Partial<Criterion>} patch */
  const update = (key, i, patch) =>
    onChange({ ...rubric, [key]: rubric[key].map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  /** @param {RubricSection} key @param {number} i */
  const remove = async (key, i) => {
    const before = rubric;
    onChange({ ...rubric, [key]: rubric[key].filter((_, j) => j !== i) });
    if (await showToast('Criterion removed', { action: 'Undo' })) {
      onChange(before);
    }
  };
  /** @param {RubricSection} key */
  const add = (key) => {
    /** @type {Criterion} */
    const item = { id: `${key}_${Date.now().toString(36)}`, description: '' };
    if (key !== 'dealbreakers') {
      item.weight = 2;
    }
    onChange({ ...rubric, [key]: [...rubric[key], item] });
  };
  const [drag, setDrag] = useState(/** @type {{ key: RubricSection, index: number } | null} */ (null));
  const [dropAt, setDropAt] = useState(/** @type {{ key: RubricSection, index: number } | null} */ (null));
  /** @param {RubricSection} key @param {number} index */
  const move = (key, index) => {
    if (!drag) {
      return;
    }
    const item = rubric[drag.key][drag.index];
    const source = rubric[drag.key].filter((_, j) => j !== drag.index);
    const target = key === drag.key ? source : [...rubric[key]];
    const at = key === drag.key && drag.index < index ? index - 1 : index;
    target.splice(at, 0, item);
    onChange({
      ...rubric,
      [drag.key]: source,
      [key]: target,
    });
  };
  const endDrag = () => {
    setDrag(null);
    setDropAt(null);
  };
  /** @param {RubricSection} key @param {number} index */
  const dropProps = (key, index) => ({
    onDragOver: (/** @type {DragEvent} */ e) => {
      if (!drag || key === 'dealbreakers') {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (dropAt?.key !== key || dropAt.index !== index) {
        setDropAt({ key, index });
      }
    },
    onDrop: (/** @type {DragEvent} */ e) => {
      if (!drag || key === 'dealbreakers') {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      move(key, index);
      endDrag();
    },
  });
  /** @param {RubricSection} key @param {number} i */
  const rowClass = (key, i) =>
    [
      'rubric-item',
      drag?.key === key && drag.index === i ? 'dragging' : '',
      dropAt?.key === key && dropAt.index === i ? 'drop-before' : '',
    ].join(' ');
  /** @param {RubricSection} key @param {string} label @param {boolean} weighted */
  const section = (key, label, weighted) => html`
    <h3 style="margin-top:16px">${label}</h3>
    <div
      class=${`rubric-list ${weighted ? 'weighted' : ''} ${dropAt?.key === key && dropAt.index === rubric[key].length ? 'drop-end' : ''}`}
      ...${dropProps(key, rubric[key].length)}
    >
      ${rubric[key].map(
        (c, i) =>
          html`<div class=${rowClass(key, i)} key=${c.id} ...${weighted ? dropProps(key, i) : {}}>
            ${
              weighted
                ? html`<span
                    class="drag-handle"
                    title="Drag to reorder or move between sections"
                    draggable="true"
                    onDragStart=${(/** @type {DragEvent} */ e) => {
                      const row = /** @type {HTMLElement} */ (e.currentTarget).parentElement;
                      if (e.dataTransfer && row) {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', c.id);
                        e.dataTransfer.setDragImage(row, 10, 10);
                      }
                      setDrag({ key, index: i });
                    }}
                    onDragEnd=${endDrag}
                  >
                    ⋮⋮
                  </span>`
                : null
            }
            <input
              type="text"
              value=${c.description}
              onInput=${(/** @type {Event} */ e) => update(key, i, { description: /** @type {HTMLInputElement} */ (e.currentTarget).value })}
            />
            ${
              weighted
                ? html`<select
                    value=${c.weight}
                    onInput=${(/** @type {Event} */ e) => update(key, i, { weight: /** @type {1|2|3} */ (Number(/** @type {HTMLSelectElement} */ (e.currentTarget).value)) })}
                  >
                    ${[3, 2, 1].map((w) => html`<option value=${w}>${WEIGHT_LABEL[w]}</option>`)}
                  </select>`
                : html`<span></span>`
            }
            <button type="button" title="Remove" aria-label="Remove criterion" onClick=${() => remove(key, i)}>
              ✕
            </button>
          </div>`,
      )}
    </div>
    <button type="button" onClick=${() => add(key)}>+ Add</button>
  `;
  return html`
    <label>Title</label>
    <input
      type="text"
      value=${rubric.title}
      onInput=${(/** @type {Event} */ e) => onChange({ ...rubric, title: /** @type {HTMLInputElement} */ (e.currentTarget).value })}
    />
    ${section('must_have', 'Must have', true)} ${section('nice_to_have', 'Nice to have', true)}
    ${section('dealbreakers', 'Dealbreakers', false)}
  `;
}

// ---------- Page ----------

function App() {
  const { data, live, load, watch } = useRun();
  useEffect(() => {
    if (data) {
      const prefix = data.meta.status === 'review' ? '⏸ Action needed · ' : '';
      document.title = `${prefix}${data.meta.name || data.meta.title || 'Analysis'} – ResumeSift`;
    }
  }, [data?.meta.name, data?.meta.title, data?.meta.status]);
  if (!data) {
    return html`<${Header} crumbs=${[{ label: 'Analysis' }]} />
      <main><h1>Loading…</h1></main>`;
  }
  return html`<${RunPage} data=${data} live=${live} load=${load} watch=${watch} />`;
}

/** @param {{ data: RunDetails, live: Progress | null, load: () => Promise<RunDetails>, watch: () => void }} props */
function RunPage({ data, live, load, watch }) {
  const { meta } = data;
  const [pending, setPending] = useState(/** @type {ToggleState | null} */ (null));
  const [initialView] = useState(readView);
  const [tab, setTab] = useState(initialView.tab);
  const [filters, setFilters] = useState(initialView.filters);
  const [sort, setSort] = useState(initialView.sort);
  const [selected, setSelected] = useState(/** @type {Set<string>} */ (new Set()));
  const [editing, setEditing] = useState(/** @type {Rubric | null} */ (null));
  const [estimate, setEstimate] = useState(/** @type {Estimate | null} */ (null));
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const searchRef = useRef(/** @type {HTMLInputElement | null} */ (null));
  const rubricRef = useRef(/** @type {HTMLDivElement | null} */ (null));

  const rows = useMemo(() => {
    const out = filterCandidates(data.results.candidates, data.reviews, filters, data.rubric);
    const f = SORTERS[sort.key];
    /** @param {Candidate} c */
    const key = (c) => (isDone(c) ? f(c, data.reviews) : 1e9);
    return out.sort((a, b) => {
      const x = key(a),
        y = key(b);
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.asc ? 1 : -1);
    });
  }, [data, filters, sort]);
  const cursor = useRowCursor(rows.filter(isDone).map((c) => c.id));

  useEffect(() => writeView(tab, filters, sort), [tab, filters, sort]);
  // The candidate page steps through the same list that is shown here.
  useEffect(() => {
    const filtered = JSON.stringify(filters) !== JSON.stringify(DEFAULT_FILTERS) || sort.key !== DEFAULT_SORT.key;
    sessionStorage.setItem(`nav:${id}`, JSON.stringify({ ids: rows.filter(isDone).map((c) => c.id), filtered }));
  }, [rows]);
  // Warn before leaving with unsaved rubric edits.
  useEffect(() => {
    if (!editing || JSON.stringify(editing) === JSON.stringify(data.rubric)) {
      return;
    }
    /** @param {BeforeUnloadEvent} e */
    const warn = (e) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [editing, data.rubric]);
  const running = meta.status === 'running';
  const reviewing = meta.status === 'review';
  const [approving, setApproving] = useState(false);
  const menuRef = useRef(/** @type {HTMLDetailsElement | null} */ (null));
  const doneCount = data.results.candidates.filter(isDone).length;
  const failedCount = data.results.candidates.length - doneCount;

  async function retry() {
    setPending('starting');
    try {
      await api(`/api/runs/${id}/retry`, { method: 'POST' });
      await load();
      watch();
    } catch (err) {
      setPending(null);
      showAlert(errorMessage(err));
      await load();
    }
  }

  // A freshly generated rubric must be reviewed: open it in the editor.
  useEffect(() => {
    if (reviewing && data.rubric && !editing) {
      setTab(1);
      setEditing(structuredClone(data.rubric));
    }
  }, [reviewing, !!data.rubric]);
  // Show what the evaluation will cost before it is approved.
  useEffect(() => {
    if (reviewing && data.rubric) {
      api(`/api/runs/${id}/estimate`, { method: 'POST' }).then(setEstimate, () => setEstimate(null));
    }
  }, [reviewing, !!data.rubric, meta.total]);
  // Keep a pending transition until the server confirms it.
  useEffect(() => {
    if ((pending === 'stopping' || pending === 'cancelling') && !running) {
      setPending(null);
    }
    if (pending === 'starting' && running) {
      setPending(null);
    }
  }, [data]);

  const stopped = meta.status === 'stopped' || meta.status === 'error';
  /** @type {ToggleState | null} */
  const toggle = pending || (running ? 'running' : stopped ? (meta.rubricChanged ? 'restart' : 'stopped') : null);
  const canEditRubric = !!data.rubric && !running && !editing;

  async function onToggle() {
    const start = toggle === 'stopped' || toggle === 'restart';
    if (toggle !== 'running' && !start) {
      return;
    }
    setPending(start ? 'starting' : 'stopping');
    try {
      await api(`/api/runs/${id}/${start ? 'resume' : 'stop'}`, { method: 'POST' });
      if (start) {
        await load();
        watch();
      }
    } catch (err) {
      setPending(null);
      showAlert(errorMessage(err));
      await load();
    }
  }

  async function onCancel() {
    const ok = await showConfirm('It cannot be resumed afterwards. Finished results are kept.', {
      title: 'Cancel this run?',
      confirmLabel: 'Cancel run',
      danger: true,
    });
    if (!ok) {
      return;
    }
    setPending('cancelling');
    try {
      await api(`/api/runs/${id}/cancel`, { method: 'POST' });
      if (!running) {
        setPending(null);
        await load();
      }
    } catch (err) {
      setPending(null);
      showAlert(errorMessage(err));
      await load();
    }
  }

  /** @param {string} key */
  const onSort = (key) =>
    setSort(sort.key === key ? { key, asc: !sort.asc } : { key, asc: key === 'rank' || key === 'name' });

  /** @param {string} cid @param {boolean} on */
  function onSelect(cid, on) {
    const next = new Set(selected);
    on ? next.add(cid) : next.delete(cid);
    setSelected(next);
  }
  /** @param {boolean} on */
  function onSelectAll(on) {
    const next = new Set(selected);
    for (const c of rows.filter(isDone)) {
      on ? next.add(c.id) : next.delete(c.id);
    }
    setSelected(next);
  }
  const canCompare = selected.size >= 2 && selected.size <= MAX_COMPARE;
  function compare() {
    if (selected.size > MAX_COMPARE) {
      showAlert(`You can compare up to ${MAX_COMPARE} candidates.`, 'Too many candidates');
    } else if (canCompare) {
      location.href = `/compare?run=${id}&ids=${[...selected].join(',')}`;
    }
  }

  /**
   * Sets a review decision on the given candidates.
   * @param {string[]} ids
   * @param {ReviewDecision | null} decision
   */
  async function decide(ids, decision) {
    if (!ids.length) {
      return;
    }
    setBulkBusy(true);
    try {
      await api(`/api/runs/${id}/reviews`, { method: 'PUT', body: JSON.stringify({ ids, decision }) });
      await load();
    } catch (err) {
      showAlert(errorMessage(err));
    } finally {
      setBulkBusy(false);
    }
  }
  /** @param {ReviewDecision} d */
  function decideKey(d) {
    if (selected.size) {
      return decide([...selected], d);
    }
    const cid = onRanking && cursor.current();
    if (cid) {
      // Like the candidate page: pressing the current decision again clears it.
      decide([cid], data.reviews[cid]?.decision === d ? null : d);
    }
  }

  /** @param {string} msg */
  async function onAdded(msg) {
    setAdding(false);
    setNotice(msg);
    const d = await load();
    if (d.meta.status === 'running') {
      watch();
    }
  }

  function jumpToRubric() {
    setTab(1);
    setTimeout(() => rubricRef.current?.scrollIntoView({ behavior: 'smooth' }));
  }

  function startEditing() {
    if (data.rubric) {
      setEditing(structuredClone(data.rubric));
    }
  }

  async function saveRubric() {
    if (!editing) {
      return;
    }
    /** @type {Rubric} */
    const rubric = {
      ...editing,
      must_have: editing.must_have.filter((c) => c.description.trim()),
      nice_to_have: editing.nice_to_have.filter((c) => c.description.trim()),
      dealbreakers: editing.dealbreakers.filter((c) => c.description.trim()),
    };
    if (!rubric.must_have.length) {
      return showAlert('Add at least one must-have criterion.', 'Rubric incomplete');
    }
    if (reviewing) {
      const ok = await showConfirm(`Start evaluating ${meta.total} resumes with this rubric?`, {
        title: 'Approve rubric?',
        confirmLabel: 'Approve & start',
      });
      if (!ok) {
        return;
      }
      setApproving(true);
      try {
        await api(`/api/runs/${id}/rubric/approve`, { method: 'POST', body: JSON.stringify(rubric) });
        setEditing(null);
        setTab(0);
        await load();
        watch();
      } catch (err) {
        showAlert(errorMessage(err));
      } finally {
        setApproving(false);
      }
      return;
    }
    const paused = meta.status === 'stopped';
    /** @type {Estimate | null} */
    const est = paused
      ? null
      : await api(`/api/runs/${id}/estimate`, { method: 'POST', body: JSON.stringify({ rubric }) }).catch(() => null);
    const msg = paused
      ? 'Save the updated rubric? The run stays paused; Restart will re-evaluate every candidate from the beginning (profiles are reused).'
      : `Re-score all candidates with the updated rubric? This re-runs the evaluation step (profiles are reused).${est ? `\n\n${estimateLine(est)}` : ''}`;
    if (!(await showConfirm(msg, { title: 'Save rubric?', confirmLabel: paused ? 'Save' : 'Re-score' }))) {
      return;
    }
    try {
      await api(`/api/runs/${id}/rubric`, { method: 'PUT', body: JSON.stringify(rubric) });
      setEditing(null);
      await load();
      if (!paused) {
        watch();
      }
    } catch (err) {
      showAlert(errorMessage(err));
    }
  }

  const onRanking = tab === 0 && !editing;
  /** @param {number} delta */
  const nav = (delta) => (onRanking ? cursor.move(delta) : pageScroll(delta, 0.3));
  /** @param {(cid: string) => void} fn */
  const withRow = (fn) => () => {
    const cid = cursor.current();
    if (cid && onRanking) {
      fn(cid);
    }
  };
  useKeys([
    { keys: 'j', desc: 'next candidate', hint: true, run: () => nav(1) },
    { keys: 'k', desc: 'previous candidate', hint: true, run: () => nav(-1) },
    { keys: 'gg', desc: 'first candidate / top', run: () => (onRanking ? cursor.to(true) : scrollTo({ top: 0 })) },
    {
      keys: 'G',
      desc: 'last candidate / bottom',
      run: () => (onRanking ? cursor.to(false) : scrollTo({ top: document.body.scrollHeight })),
    },
    {
      keys: 'Enter',
      label: 'Enter / o',
      desc: 'open candidate',
      hint: true,
      run: withRow((cid) => (location.href = candidateUrl(id, cid))),
    },
    { keys: 'o', desc: 'open candidate', run: withRow((cid) => (location.href = candidateUrl(id, cid))) },
    { keys: 'x', desc: 'select candidate', hint: true, run: withRow((cid) => onSelect(cid, !selected.has(cid))) },
    { keys: 'c', desc: 'compare selected', hint: true, run: compare },
    { keys: 'y', desc: 'mark Yes (selected or current)', run: () => decideKey('yes') },
    { keys: 'm', desc: 'mark Maybe (selected or current)', run: () => decideKey('maybe') },
    { keys: 'n', desc: 'mark No (selected or current)', run: () => decideKey('no') },
    { keys: '/', desc: 'search', hint: true, run: () => (setTab(0), setTimeout(() => focusInput(searchRef.current))) },
    { keys: '1', desc: 'Ranking tab', run: () => setTab(0) },
    { keys: '2', desc: 'Rubric tab', run: () => setTab(1) },
    { keys: '3', desc: 'Job description tab', run: () => setTab(2) },
    { keys: 'h', desc: 'previous tab', hint: true, run: () => setTab(Math.max(0, tab - 1)) },
    { keys: 'l', desc: 'next tab', hint: true, run: () => setTab(Math.min(TABS.length - 1, tab + 1)) },
    { keys: 'e', desc: 'edit rubric', run: () => (setTab(1), canEditRubric && startEditing()) },
    { keys: 's', desc: 'pause analysis', run: () => toggle === 'running' && onToggle() },
    {
      keys: 'r',
      desc: 'resume / restart analysis',
      run: () => (toggle === 'stopped' || toggle === 'restart') && onToggle(),
    },
    { keys: 'u', desc: 'back to all analyses', hint: true, run: () => (location.href = '/') },
    { keys: 'R', desc: 'retry failed resumes', run: () => failedCount > 0 && !running && !reviewing && retry() },
  ]);

  return html`
    <${Header} crumbs=${[{ label: 'Analysis' }]} />
    <main>
      <div class="row" style="margin-bottom:16px">
        <div>
          <h1>${meta.name || meta.title || 'Analysis in progress…'}</h1>
          <div class="muted small">
            ${meta.title && meta.name ? `${meta.title} · ` : ''}${fmtDate(meta.createdAt)} · ${meta.total} resumes ·
            model: ${meta.model}
          </div>
          ${
            meta.usage?.calls
              ? html`<div
                  class="muted small"
                  title="Tokens used by this analysis so far. Cached results cost nothing. Set prices in Settings to see a cost."
                >
                  Used: ${usageLine(meta.usage, data.usageCost)}
                </div>`
              : null
          }
        </div>
        <div class="spacer"></div>
        <${RunToggle} state=${toggle} onClick=${onToggle} />
        ${(running || reviewing) && html`<${NotifyToggle} />`}
        ${
          failedCount > 0 &&
          !running &&
          !reviewing &&
          meta.status !== 'cancelled' &&
          html`<button disabled=${!!pending} title="Analyze the failed resumes again (R)" onClick=${retry}>
            ↻ Retry failed (${failedCount})
          </button>`
        }
        ${doneCount > 0 && html`<a class="btn" href=${`/api/runs/${id}/export.csv`}>⬇ Export CSV</a>`}
        <details class="menu" ref=${menuRef}>
          <summary class="btn" aria-label="More actions">⋯ More</summary>
          <div class="menu-items" onClick=${() => menuRef.current?.removeAttribute('open')}>
            ${
              (meta.status === 'done' || meta.status === 'error' || meta.status === 'stopped') &&
              html`<button disabled=${!!pending} onClick=${() => setAdding(!adding)}>+ Add resumes</button>`
            }
            <a class="btn" href=${`/?from=${id}`}>⧉ Duplicate analysis</a>
            ${
              (running || reviewing || meta.status === 'stopped') &&
              html`<button
                class="danger"
                disabled=${!!pending}
                title="Cancel this run for good (finished results are kept)"
                onClick=${onCancel}
              >
                ✕ Cancel run
              </button>`
            }
          </div>
        </details>
      </div>

      <${ProgressPanel}
        data=${data}
        live=${live}
        approving=${approving}
        estimate=${estimate}
        onApprove=${saveRubric}
        onReview=${jumpToRubric}
      />
      ${adding && html`<${AddResumes} folder=${meta.folder} onDone=${onAdded} onCancel=${() => setAdding(false)} />`}
      ${
        notice &&
        html`<div class="success row" style="margin-bottom:16px">
          ${notice}<span class="spacer"></span><button type="button" onClick=${() => setNotice('')}>✕</button>
        </div>`
      }
      ${meta.status === 'error' && html`<div class="error" style="margin-bottom:16px">Run failed: ${meta.error}</div>`}
      ${!reviewing && html`<${Stats} data=${data} />`}

      <div class="tabs" style="margin-top:20px">
        ${TABS.map((t, i) => html`<button class=${tab === i ? 'active' : ''} title=${`Key: ${i + 1}`} onClick=${() => setTab(i)}>${t.label}</button>`)}
      </div>

      <section hidden=${tab !== 0}>
        <div class="panel">
          <div class="row" style="margin-bottom:12px">
            <${FilterBar}
              filters=${filters}
              setFilters=${setFilters}
              searchRef=${searchRef}
              hiddenDq=${data.results.candidates.filter((c) => isDone(c) && c.disqualified).length}
            />
            <span class="muted small">${rows.length} of ${data.results.candidates.length} candidates</span>
          </div>
          ${
            selected.size > 0 &&
            html`<${BulkBar}
              count=${selected.size}
              busy=${bulkBusy}
              canCompare=${canCompare}
              onDecide=${(/** @type {ReviewDecision | null} */ d) => decide([...selected], d)}
              onCompare=${compare}
              onClear=${() => setSelected(new Set())}
            />`
          }
          <${CandidateTable}
            data=${data}
            rows=${rows}
            sort=${sort}
            onSort=${onSort}
            selected=${selected}
            onSelect=${onSelect}
            onSelectAll=${onSelectAll}
            cur=${cursor.current()}
            onClearFilters=${() => setFilters(DEFAULT_FILTERS)}
          />
        </div>
      </section>

      <section hidden=${tab !== 1}>
        <div class="panel" ref=${rubricRef}>
          <div class="row">
            <h2 style="margin:0">Evaluation rubric</h2>
            <span class="spacer"></span>
            ${canEditRubric && html`<button onClick=${startEditing}>✎ Edit</button>`}
            ${
              editing &&
              (reviewing
                ? html`<button class="primary" disabled=${approving} onClick=${saveRubric}>
                    ${approving ? 'Starting…' : '✓ Approve & start evaluation'}
                  </button>`
                : html`<button class="primary" onClick=${saveRubric}>Save & re-score</button>
                    <button onClick=${() => setEditing(null)}>Cancel</button>`)
            }
          </div>
          <p class="muted small">
            Score = weighted share of criteria met (met = 1, partial = 0.5). Nice-to-have criteria count at half weight.
            Triggered dealbreakers disqualify a candidate.
          </p>
          ${
            editing
              ? html`<${RubricEditor} rubric=${editing} onChange=${setEditing} /> ${
                    reviewing &&
                    html`<div class="row" style="margin-top:16px">
                      <span class="spacer"></span>
                      <button class="primary" disabled=${approving} onClick=${saveRubric}>
                        ${approving ? 'Starting…' : '✓ Approve & start evaluation'}
                      </button>
                    </div>`
                  }`
              : data.rubric
                ? html`<${RubricView} data=${data} rubric=${data.rubric} />`
                : html`<div class="empty">Rubric is being generated…</div>`
          }
        </div>
      </section>

      <section hidden=${tab !== 2}>
        <div class="panel"><pre style="white-space:pre-wrap;margin:0;font-family:inherit">${meta.jobPrompt}</pre></div>
      </section>
    </main>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById('app')));
