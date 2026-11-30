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
  candName,
  isDone,
  fmtDate,
  candidateUrl,
} from './common.js';
import { useKeys, useRowCursor, focusInput, pageScroll } from './keys.js';

/** @typedef {import('../../src/types.js').RunDetails} RunDetails */
/** @typedef {import('../../src/types.js').Progress} Progress */
/** @typedef {import('../../src/types.js').Rubric} Rubric */
/** @typedef {import('../../src/types.js').Criterion} Criterion */
/** @typedef {import('../../src/types.js').Candidate} Candidate */
/** @typedef {import('../../src/types.js').DoneCandidate} DoneCandidate */
/** @typedef {import('../../src/types.js').Reviews} Reviews */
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
  rerank: 'Comparing top candidates',
  done: 'Complete',
  error: 'Failed',
  stopped: 'Paused',
  cancelled: 'Cancelled',
};
const FINISHED = ['done', 'error', 'stopped', 'cancelled', 'review'];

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

/** @param {{ data: RunDetails, live: Progress | null, approving: boolean, onApprove: () => void, onReview: () => void }} props */
function ProgressPanel({ data, live, approving, onApprove, onReview }) {
  const { meta, results } = data;
  let stage, count, pct, msg;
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
  }
  return html`<section class="panel">
    <div class="row"><b>${stage}</b><span class="spacer"></span><span class="muted">${count}</span></div>
    <div class="progress" style="margin:10px 0"><i style=${{ width: `${pct}%` }}></i></div>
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
 */
function filterCandidates(candidates, reviews, f) {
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
    if (f.rec && REC_ORDER[c.evaluation.recommendation] > REC_ORDER[f.rec]) {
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

/** @param {{ filters: Filters, setFilters: (f: Filters) => void, searchRef: any }} props */
function FilterBar({ filters, setFilters, searchRef }) {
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
    <select style="width:auto" value=${filters.rec} onInput=${bind('rec')}>
      <option value="">All recommendations</option>
      <option value="strong_yes">Strong yes</option>
      <option value="yes">Yes +</option>
      <option value="maybe">Maybe +</option>
    </select>
    <select style="width:auto" value=${filters.review} onInput=${bind('review')}>
      <option value="">All reviews</option>
      <option value="yes">My review: Yes</option>
      <option value="maybe">My review: Maybe</option>
      <option value="no">My review: No</option>
      <option value="yes,maybe">My review: Yes + Maybe</option>
      <option value="none">Not reviewed yet</option>
    </select>
    <label class="check"
      ><input type="checkbox" checked=${filters.hideDq} onInput=${bind('hideDq', (el) => el.checked)} /> Hide
      disqualified</label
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

/** @param {{ c: DoneCandidate, review: import('../../src/types.js').Review | undefined, selected: boolean, current: boolean, onSelect: (id: string, on: boolean) => void }} props */
function CandidateRow({ c, review, selected, current, onSelect }) {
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
        checked=${selected}
        onChange=${(/** @type {Event} */ e) => onSelect(c.id, /** @type {HTMLInputElement} */ (e.currentTarget).checked)}
      />
    </td>
    <td class="nowrap">
      <b>${c.rank}</b>${c.llmRank && html` <span title="Refined by side-by-side comparison" class="small">★</span>`}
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
    <td><${RecBadge} c=${c} /></td>
    <td class="review-cell">
      ${review?.decision ? html`<${ReviewBadge} review=${review} />` : html`<span class="small muted">—</span>`}
      ${review?.notes?.trim() && html`<div class="small clamp-2" title=${review.notes}>📝 ${review.notes}</div>`}
    </td>
  </tr>`;
}

/**
 * @param {{ data: RunDetails, rows: Candidate[], sort: { key: string, asc: boolean }, onSort: (key: string) => void,
 *   selected: Set<string>, onSelect: (id: string, on: boolean) => void, cur: string | null }} props
 */
function CandidateTable({ data, rows, sort, onSort, selected, onSelect, cur }) {
  if (!rows.length) {
    return html`<div class="empty">
      ${data.results.candidates.length ? 'No candidates match the filters.' : 'Results will appear here as resumes are analyzed.'}
    </div>`;
  }
  /** @param {string} key @param {string} label */
  const th = (key, label) =>
    html`<th class=${sort.key === key ? `sorted ${sort.asc ? 'asc' : ''}` : ''} onClick=${() => onSort(key)}>
      ${label}
    </th>`;
  const w = data.meta.presentationWeight ?? 0;
  return html`
    <table class="cand-table">
      <thead>
        <tr>
          <th></th>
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
                review=${data.reviews[c.id]}
                selected=${selected.has(c.id)}
                current=${cur === c.id}
                onSelect=${onSelect}
              />`
            : html`<${FailedRow} key=${c.id} c=${c} />`,
        )}
      </tbody>
    </table>
    <div class="small muted" style="margin-top:8px">
      ${rows.length} candidate(s) shown · Score = ${Math.round((1 - w) * 100)}% job fit + ${Math.round(w * 100)}%
      presentation · ★ = order refined by side-by-side comparison of the top ${data.meta.rerankTop ?? 15} qualified
      candidates not rated No
    </div>
  `;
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
            <div class="icon">•</div>
            <div>
              <b>${c.description}</b>
              <div class="weight">
                ${showWeight ? `weight ${c.weight} · ` : ''}<code>${c.id}</code>${s ? ` · met by ${s.met} (${s.partial} partial) of ${s.total}` : ''}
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
  const remove = (key, i) => onChange({ ...rubric, [key]: rubric[key].filter((_, j) => j !== i) });
  /** @param {RubricSection} key */
  const add = (key) => {
    /** @type {Criterion} */
    const item = { id: `${key}_${Date.now().toString(36)}`, description: '' };
    if (key !== 'dealbreakers') {
      item.weight = 2;
    }
    onChange({ ...rubric, [key]: [...rubric[key], item] });
  };
  /** @param {RubricSection} key @param {string} label @param {boolean} weighted */
  const section = (key, label, weighted) => html`
    <h3 style="margin-top:16px">${label}</h3>
    <div>
      ${rubric[key].map(
        (c, i) =>
          html`<div class="rubric-item" key=${c.id}>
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
            <button type="button" title="Remove" onClick=${() => remove(key, i)}>✕</button>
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
  const [tab, setTab] = useState(0);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [sort, setSort] = useState({ key: 'rank', asc: true });
  const [selected, setSelected] = useState(/** @type {Set<string>} */ (new Set()));
  const [editing, setEditing] = useState(/** @type {Rubric | null} */ (null));
  const searchRef = useRef(/** @type {HTMLInputElement | null} */ (null));
  const rubricRef = useRef(/** @type {HTMLDivElement | null} */ (null));

  const rows = useMemo(() => {
    const out = filterCandidates(data.results.candidates, data.reviews, filters);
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

  const running = meta.status === 'running';
  const reviewing = meta.status === 'review';
  const [approving, setApproving] = useState(false);

  // A freshly generated rubric must be reviewed: open it in the editor.
  useEffect(() => {
    if (reviewing && data.rubric && !editing) {
      setTab(1);
      setEditing(structuredClone(data.rubric));
    }
  }, [reviewing, !!data.rubric]);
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
      alert(errorMessage(err));
      await load();
    }
  }

  async function onCancel() {
    if (!confirm('Cancel this run? It cannot be resumed afterwards. Finished results are kept.')) {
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
      alert(errorMessage(err));
      await load();
    }
  }

  /** @param {string} key */
  const onSort = (key) =>
    setSort(sort.key === key ? { key, asc: !sort.asc } : { key, asc: key === 'rank' || key === 'name' });

  /** @param {string} cid @param {boolean} on */
  function onSelect(cid, on) {
    const next = new Set(selected);
    if (on && next.size >= MAX_COMPARE) {
      alert(`You can compare up to ${MAX_COMPARE} candidates.`);
      setSelected(new Set(selected)); // re-render to uncheck the box
      return;
    }
    on ? next.add(cid) : next.delete(cid);
    setSelected(next);
  }
  const compare = () => selected.size >= 2 && (location.href = `/compare?run=${id}&ids=${[...selected].join(',')}`);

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
      return alert('Add at least one must-have criterion.');
    }
    if (reviewing) {
      if (!confirm(`Approve this rubric and start evaluating ${meta.total} resumes?`)) {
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
        alert(errorMessage(err));
      } finally {
        setApproving(false);
      }
      return;
    }
    const paused = meta.status === 'stopped';
    const msg = paused
      ? 'Save the updated rubric? The run stays paused; Restart will re-evaluate every candidate from the beginning (profiles are reused).'
      : 'Re-score all candidates with the updated rubric? This re-runs the evaluation step (profiles are reused).';
    if (!confirm(msg)) {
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
      alert(errorMessage(err));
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
    { keys: 'x', desc: 'select for compare', hint: true, run: withRow((cid) => onSelect(cid, !selected.has(cid))) },
    { keys: 'c', desc: 'compare selected', hint: true, run: compare },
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
        </div>
        <div class="spacer"></div>
        <${RunToggle} state=${toggle} onClick=${onToggle} />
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
        <a class="btn" href=${`/api/runs/${id}/export.csv`}>⬇ Export CSV</a>
      </div>

      <${ProgressPanel}
        data=${data}
        live=${live}
        approving=${approving}
        onApprove=${saveRubric}
        onReview=${jumpToRubric}
      />
      ${meta.status === 'error' && html`<div class="error" style="margin-bottom:16px">Run failed: ${meta.error}</div>`}
      ${!reviewing && html`<${Stats} data=${data} />`}

      <div class="tabs" style="margin-top:20px">
        ${TABS.map((t, i) => html`<button class=${tab === i ? 'active' : ''} title=${`Key: ${i + 1}`} onClick=${() => setTab(i)}>${t.label}</button>`)}
      </div>

      <section hidden=${tab !== 0}>
        <div class="panel">
          <div class="row" style="margin-bottom:12px">
            <${FilterBar} filters=${filters} setFilters=${setFilters} searchRef=${searchRef} />
            <span class="muted small">${rows.length} of ${data.results.candidates.length} candidates</span>
            <span class="spacer"></span>
            <button class="primary" disabled=${selected.size < 2} onClick=${compare}>Compare (${selected.size})</button>
          </div>
          <${CandidateTable}
            data=${data}
            rows=${rows}
            sort=${sort}
            onSort=${onSort}
            selected=${selected}
            onSelect=${onSelect}
            cur=${cursor.current()}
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
