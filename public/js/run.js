import { api, $, qs, esc, header, scoreBar, recBadge, candName, fmtDate, histogram, STATUS_ICON, reviewBadge } from './common.js';
import { initKeys, rowCursor, focusInput, pageScroll } from './keys.js';

const id = qs('id');
let data;
let sort = { key: 'rank', asc: true };
const selected = new Set();
let editing = null;
const cursor = rowCursor('#table tbody tr[data-id]');

header([{ label: 'Analysis' }]);
$('#export').href = `/api/runs/${id}/export.csv`;

const tabs = [...document.querySelectorAll('.tabs button')];
const showTab = (b) => {
  tabs.forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
};
tabs.forEach((b) => b.addEventListener('click', () => showTab(b)));
tabs.forEach((b, i) => (b.title = `Key: ${i + 1}`));
['#q', '#min', '#rec', '#review-filter', '#hide-dq', '#show-errors'].forEach((s) => $(s).addEventListener('input', renderTable));
$('#compare').addEventListener('click', () => (location.href = `/compare?run=${id}&ids=${[...selected].join(',')}`));

async function load() {
  data = await api(`/api/runs/${id}`);
  render();
}

function render() {
  const { meta, rubric } = data;
  document.title = `${meta.name || meta.title || 'Analysis'} – ResumeSift`;
  $('#title').textContent = meta.name || meta.title || 'Analysis in progress…';
  $('#subtitle').textContent = `${meta.title && meta.name ? meta.title + ' · ' : ''}${fmtDate(meta.createdAt)} · ${meta.total} resumes · model: ${meta.model}`;
  $('#job').textContent = meta.jobPrompt;
  $('#run-error').innerHTML = meta.status === 'error' ? `<div class="error" style="margin-bottom:16px">Run failed: ${esc(meta.error)}</div>` : '';
  renderControls();
  renderStats();
  renderTable();
  if (!editing) renderRubric(rubric);
}

function renderControls() {
  const { meta, results } = data;
  const running = meta.status === 'running';
  const stopped = meta.status === 'stopped' || meta.status === 'error';
  // Keep a pending transition until the server confirms it.
  if ((['stopping', 'cancelling'].includes(pending) && !running) || (pending === 'starting' && running)) pending = null;
  setToggle(pending || (running ? 'running' : stopped ? (meta.rubricChanged ? 'restart' : 'stopped') : null));
  $('#run-cancel').hidden = !(running || meta.status === 'stopped');
  $('#run-cancel').disabled = !!pending;
  if (running && data.progress) renderProgress(data.progress);
  if (meta.status === 'stopped' || meta.status === 'cancelled') {
    const done = results.candidates.filter((c) => c.status === 'done').length;
    $('#progress-panel').hidden = false;
    $('#progress-stage').textContent = meta.status === 'cancelled' ? 'Cancelled' : meta.interrupted ? 'Paused (server restarted)' : 'Paused';
    $('#progress-count').textContent = `${done}/${meta.total}`;
    $('#progress-bar').style.width = `${(done / meta.total) * 95}%`;
    $('#progress-msg').textContent =
      meta.status === 'cancelled'
        ? 'This run was cancelled. Finished results are kept; edit the rubric to re-score them.'
        : meta.rubricChanged
          ? 'Rubric changed — Restart re-evaluates every candidate from the beginning with the new rubric.'
          : 'Resume to analyze the remaining resumes. Finished ones are kept. Editing the rubric will restart evaluation from the beginning.';
  }
}

// Single run control. The label shows the action, the dot shows the current state.
let pending = null;
let toggleState = null;
const TOGGLE = {
  running: { label: 'Pause', title: 'Analysis is running — click to pause (s)', cls: 'is-running' },
  stopping: { label: 'Pausing…', title: 'Finishing in-flight resumes', cls: 'is-busy', disabled: true },
  cancelling: { label: 'Cancelling…', title: 'Cancelling the run', cls: 'is-busy', disabled: true },
  starting: { label: 'Starting…', title: 'Starting analysis', cls: 'is-busy', disabled: true },
  stopped: { label: '▶ Resume', title: 'Analysis is paused — click to resume (r)', cls: 'primary', icon: false },
  restart: { label: '↻ Restart', title: 'Rubric changed — re-evaluate all candidates from the beginning (r)', cls: 'primary', icon: false },
};
function setToggle(state) {
  toggleState = state;
  const b = $('#run-toggle');
  const s = TOGGLE[state];
  b.hidden = !s;
  if (!s) return;
  b.className = s.cls;
  b.disabled = !!s.disabled;
  b.title = s.title;
  b.innerHTML = `${s.icon === false ? '' : '<span class="dot"></span>'}${s.label}`;
}

$('#run-toggle').addEventListener('click', async () => {
  const start = toggleState === 'stopped' || toggleState === 'restart';
  if (toggleState !== 'running' && !start) return;
  pending = start ? 'starting' : 'stopping';
  renderControls();
  try {
    await api(`/api/runs/${id}/${start ? 'resume' : 'stop'}`, { method: 'POST' });
    if (start) {
      await load();
      watch();
    }
  } catch (err) {
    pending = null;
    alert(err.message);
    await load();
  }
});

$('#run-cancel').addEventListener('click', async () => {
  if (!confirm('Cancel this run? It cannot be resumed afterwards. Finished results are kept.')) return;
  const wasRunning = data.meta.status === 'running';
  pending = 'cancelling';
  renderControls();
  try {
    await api(`/api/runs/${id}/cancel`, { method: 'POST' });
    if (!wasRunning) {
      pending = null;
      await load();
    }
  } catch (err) {
    pending = null;
    alert(err.message);
    await load();
  }
});

function renderStats() {
  const cs = data.results.candidates;
  const done = cs.filter((c) => c.status === 'done');
  const ok = done.filter((c) => !c.disqualified);
  const strong = ok.filter((c) => ['strong_yes', 'yes'].includes(c.evaluation.recommendation));
  const avg = ok.length ? ok.reduce((s, c) => s + c.score, 0) / ok.length : 0;
  $('#stats').innerHTML = `
    <div class="panel stat"><div class="l">Analyzed</div><div class="v">${done.length}<span class="muted" style="font-size:16px"> / ${data.meta.total}</span></div>
      <div class="small muted">${cs.length - done.length} failed · ${done.length - ok.length} disqualified</div></div>
    <div class="panel stat"><div class="l">Recommended</div><div class="v" style="color:var(--green)">${strong.length}</div>
      <div class="small muted">${ok.filter((c) => c.evaluation.recommendation === 'strong_yes').length} strong yes</div></div>
    <div class="panel stat"><div class="l">Average score</div><div class="v">${avg.toFixed(1)}</div>
      <div class="small muted">Top: ${ok.length ? Math.max(...ok.map((c) => c.score)).toFixed(1) : '—'}</div></div>
    <div class="panel stat" style="padding:10px 14px"><div class="l">Score distribution</div>${histogram(ok.map((c) => c.score), { height: 80 })}</div>`;
}

const sorters = {
  rank: (c) => c.rank ?? 1e9,
  name: (c) => candName(c).toLowerCase(),
  score: (c) => c.score ?? -1,
  fit: (c) => c.fitScore ?? -1,
  presentation: (c) => c.presentationScore ?? -1,
  must: (c) => c.mustMet + c.mustPartial / 2,
  years: (c) => c.profile?.total_years_experience ?? -1,
  review: (c) => -({ yes: 3, maybe: 2, no: 1 }[data.reviews?.[c.id]?.decision] ?? 0),
};
const REC_ORDER = { strong_yes: 0, yes: 1, maybe: 2, no: 3 };

function filtered() {
  const q = $('#q').value.trim().toLowerCase();
  const min = Number($('#min').value) || 0;
  const rec = $('#rec').value;
  const reviewF = $('#review-filter').value;
  const showErr = $('#show-errors').checked;
  return data.results.candidates.filter((c) => {
    if (c.status !== 'done') return showErr;
    if ($('#hide-dq').checked && c.disqualified) return false;
    if (c.score < min) return false;
    if (reviewF) {
      const d = data.reviews?.[c.id]?.decision || 'none';
      if (!reviewF.split(',').includes(d)) return false;
    }
    if (rec && REC_ORDER[c.evaluation.recommendation] > REC_ORDER[rec]) return false;
    if (q) {
      const hay = [candName(c), c.profile.headline, c.profile.current_role, c.profile.current_company, c.profile.location, ...c.profile.skills, c.file, data.reviews?.[c.id]?.notes || ''].join(' ').toLowerCase();
      if (!q.split(/\s+/).every((t) => hay.includes(t))) return false;
    }
    return true;
  });
}

function renderTable() {
  if (!data) return;
  const rows = filtered();
  $('#count').textContent = `${rows.length} of ${data.results.candidates.length} candidates`;
  const f = sorters[sort.key];
  rows.sort((a, b) => {
    const x = f(a), y = f(b);
    return (x < y ? -1 : x > y ? 1 : 0) * (sort.asc ? 1 : -1);
  });
  if (!rows.length) {
    $('#table').innerHTML = `<div class="empty">${data.results.candidates.length ? 'No candidates match the filters.' : 'Results will appear here as resumes are analyzed.'}</div>`;
    return;
  }
  const th = (key, label) => `<th data-sort="${key}" class="${sort.key === key ? `sorted ${sort.asc ? 'asc' : ''}` : ''}">${label}</th>`;
  $('#table').innerHTML = `<table class="cand-table"><thead><tr><th></th>${th('rank', '#')}${th('name', 'Candidate')}${th('score', 'Score')}${th('must', 'Must-haves')}<th>AI verdict</th>${th('review', 'Your review')}</tr></thead><tbody>${rows
    .map((c) => {
      if (c.status !== 'done') {
        return `<tr class="dq"><td></td><td>—</td><td colspan="5"><b>${esc(c.file)}</b> <span class="small" style="color:var(--red)">${esc(c.error)}${c.attempts >= 2 ? ` · skipped after ${c.attempts} attempts` : ''}</span></td></tr>`;
      }
      const url = `/candidate?run=${id}&c=${c.id}`;
      const p = c.profile;
      const review = data.reviews?.[c.id];
      const role = [p.current_role, p.current_company].filter(Boolean).join(' @ ') || p.headline;
      const meta = [role, p.location, p.total_years_experience ? `${p.total_years_experience}y exp` : ''].filter(Boolean).join(' · ');
      const sub = [c.fitScore != null ? `fit ${Math.round(c.fitScore)}` : '', c.presentationScore != null ? `pres ${c.presentationScore}/10` : ''].filter(Boolean).join(' · ');
      return `<tr data-id="${c.id}" class="${c.disqualified ? 'dq' : ''}">
        <td><input type="checkbox" data-sel="${c.id}" ${selected.has(c.id) ? 'checked' : ''}></td>
        <td class="nowrap"><b>${c.rank}</b>${c.llmRank ? ' <span title="Refined by side-by-side comparison" class="small">★</span>' : ''}</td>
        <td class="cand-cell">
          <a href="${url}"><b>${esc(candName(c))}</b></a>
          <div class="small muted clamp-1" title="${esc(meta)}">${esc(meta)}</div>
          ${c.evaluation.brief ? `<div class="small clamp-2 brief" title="${esc(c.evaluation.brief)}">${esc(c.evaluation.brief)}</div>` : ''}
        </td>
        <td class="nowrap">${scoreBar(c.score)}${sub ? `<div class="small muted" title="${esc(c.presentation?.summary || '')}">${sub}</div>` : ''}</td>
        <td class="nowrap"><b>${c.mustMet}</b><span class="muted">/${c.mustTotal}</span>${c.mustPartial ? `<div class="small muted">+${c.mustPartial} partial</div>` : ''}</td>
        <td>${recBadge(c)}</td>
        <td class="review-cell">${review?.decision ? reviewBadge(review) : '<span class="small muted">—</span>'}${review?.notes?.trim() ? `<div class="small clamp-2" title="${esc(review.notes)}">📝 ${esc(review.notes)}</div>` : ''}</td>
      </tr>`;
    })
    .join('')}</tbody></table><div class="small muted" style="margin-top:8px">${rows.length} candidate(s) shown · Score = ${Math.round((1 - (data.meta.presentationWeight ?? 0)) * 100)}% job fit + ${Math.round((data.meta.presentationWeight ?? 0) * 100)}% presentation · ★ = order refined by side-by-side comparison of the shortlist</div>`;
  cursor.refresh();
  document.querySelectorAll('[data-sort]').forEach((h) =>
    h.addEventListener('click', () => {
      const k = h.dataset.sort;
      sort = sort.key === k ? { key: k, asc: !sort.asc } : { key: k, asc: k === 'rank' || k === 'name' };
      renderTable();
    }),
  );
  document.querySelectorAll('[data-sel]').forEach((cb) =>
    cb.addEventListener('change', () => {
      cb.checked ? selected.add(cb.dataset.sel) : selected.delete(cb.dataset.sel);
      if (selected.size > 4) {
        alert('You can compare up to 4 candidates.');
        selected.delete(cb.dataset.sel);
        cb.checked = false;
      }
      updateCompare();
    }),
  );
}

function updateCompare() {
  $('#compare').textContent = `Compare (${selected.size})`;
  $('#compare').disabled = selected.size < 2;
}

// ---------- Rubric ----------
function renderRubric(rubric) {
  if (!rubric) {
    $('#rubric').innerHTML = '<div class="empty">Rubric is being generated…</div>';
    $('#rubric-edit').hidden = true;
    return;
  }
  $('#rubric-edit').hidden = data.meta.status === 'running';
  const stats = criterionStats();
  const list = (items, showWeight) =>
    items.length
      ? items
          .map((c) => {
            const s = stats[c.id];
            return `<div class="crit"><div class="icon">•</div><div><b>${esc(c.description)}</b>
              <div class="weight">${showWeight ? `weight ${c.weight} · ` : ''}<code>${esc(c.id)}</code>${s ? ` · met by ${s.met} (${s.partial} partial) of ${s.total}` : ''}</div></div></div>`;
          })
          .join('')
      : '<div class="muted">None</div>';
  $('#rubric').innerHTML = `<p><b>${esc(rubric.title)}</b> — ${esc(rubric.summary)}</p>
    <div class="grid cols-2"><div><h3>Must have</h3>${list(rubric.must_have, true)}</div>
    <div><h3>Nice to have</h3>${list(rubric.nice_to_have, true)}<h3 style="margin-top:20px">Dealbreakers</h3>${list(rubric.dealbreakers, false)}</div></div>`;
}

function criterionStats() {
  const out = {};
  for (const c of data.results.candidates) {
    if (c.status !== 'done') continue;
    for (const e of c.evaluation.criteria) {
      out[e.id] ??= { met: 0, partial: 0, total: 0 };
      out[e.id].total++;
      if (e.status === 'met') out[e.id].met++;
      if (e.status === 'partial') out[e.id].partial++;
    }
  }
  return out;
}

function renderRubricEditor() {
  const section = (key, label, weighted) => `<h3 style="margin-top:16px">${label}</h3><div data-list="${key}">${editing[key]
    .map(
      (c, i) => `<div class="rubric-item">
        <input type="text" data-k="${key}" data-i="${i}" data-f="description" value="${esc(c.description)}">
        ${weighted ? `<select data-k="${key}" data-i="${i}" data-f="weight">${[3, 2, 1].map((w) => `<option value="${w}" ${c.weight === w ? 'selected' : ''}>${['', 'Minor', 'Important', 'Critical'][w]}</option>`).join('')}</select>` : '<span></span>'}
        <button type="button" data-rm="${key}" data-i="${i}" title="Remove">✕</button></div>`,
    )
    .join('')}</div><button type="button" data-add="${key}">+ Add</button>`;
  $('#rubric').innerHTML = `<label>Title</label><input type="text" id="r-title" value="${esc(editing.title)}">
    ${section('must_have', 'Must have', true)}${section('nice_to_have', 'Nice to have', true)}${section('dealbreakers', 'Dealbreakers', false)}`;
  $('#r-title').addEventListener('input', (e) => (editing.title = e.target.value));
  $('#rubric').querySelectorAll('[data-f]').forEach((el) =>
    el.addEventListener('input', () => {
      const v = el.dataset.f === 'weight' ? Number(el.value) : el.value;
      editing[el.dataset.k][el.dataset.i][el.dataset.f] = v;
    }),
  );
  $('#rubric').querySelectorAll('[data-rm]').forEach((b) =>
    b.addEventListener('click', () => {
      editing[b.dataset.rm].splice(Number(b.dataset.i), 1);
      renderRubricEditor();
    }),
  );
  $('#rubric').querySelectorAll('[data-add]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = b.dataset.add;
      const item = { id: `${k}_${Date.now().toString(36)}`, description: '' };
      if (k !== 'dealbreakers') item.weight = 2;
      editing[k].push(item);
      renderRubricEditor();
    }),
  );
}

$('#rubric-edit').addEventListener('click', () => {
  editing = structuredClone(data.rubric);
  ['#rubric-edit', '#rubric-save', '#rubric-cancel'].forEach((s) => ($(s).hidden = s === '#rubric-edit'));
  renderRubricEditor();
});
$('#rubric-cancel').addEventListener('click', () => {
  editing = null;
  ['#rubric-edit', '#rubric-save', '#rubric-cancel'].forEach((s) => ($(s).hidden = s !== '#rubric-edit'));
  renderRubric(data.rubric);
});
$('#rubric-save').addEventListener('click', async () => {
  for (const k of ['must_have', 'nice_to_have', 'dealbreakers']) editing[k] = editing[k].filter((c) => c.description.trim());
  if (!editing.must_have.length) return alert('Add at least one must-have criterion.');
  const paused = data.meta.status === 'stopped';
  const msg = paused
    ? 'Save the updated rubric? The run stays paused; Restart will re-evaluate every candidate from the beginning (profiles are reused).'
    : 'Re-score all candidates with the updated rubric? This re-runs the evaluation step (profiles are reused).';
  if (!confirm(msg)) return;
  try {
    await api(`/api/runs/${id}/rubric`, { method: 'PUT', body: JSON.stringify(editing) });
    editing = null;
    ['#rubric-edit', '#rubric-save', '#rubric-cancel'].forEach((s) => ($(s).hidden = s !== '#rubric-edit'));
    await load();
    if (!paused) watch();
  } catch (err) {
    alert(err.message);
  }
});

// ---------- Live progress ----------
const STAGES = { rubric: 'Building rubric', analyze: 'Analyzing resumes', rerank: 'Comparing top candidates', done: 'Complete', error: 'Failed', stopped: 'Paused', cancelled: 'Cancelled' };
let es = null;
function renderProgress(p) {
  $('#progress-panel').hidden = false;
  $('#progress-stage').textContent = STAGES[p.stage] || p.stage;
  $('#progress-count').textContent = `${p.done}/${p.total}${p.failed ? ` · ${p.failed} failed` : ''}`;
  $('#progress-bar').style.width = `${p.stage === 'done' ? 100 : (p.done / p.total) * (p.stage === 'rerank' ? 100 : 95)}%`;
  $('#progress-msg').textContent = p.message || '';
}
function unwatch() {
  es?.close();
  es = null;
}
function watch() {
  unwatch();
  const source = (es = new EventSource(`/api/runs/${id}/events`));
  let lastReload = 0;
  source.onmessage = async (e) => {
    const p = JSON.parse(e.data);
    if (p.stage === 'idle') return source.close();
    renderProgress(p);
    if (p.stage === 'done' || p.stage === 'error' || p.stage === 'stopped' || p.stage === 'cancelled') {
      source.close();
      await load();
      if (p.stage === 'done' || p.stage === 'error') setTimeout(() => ($('#progress-panel').hidden = true), 2500);
    } else if (Date.now() - lastReload > 4000) {
      lastReload = Date.now();
      load();
    }
  };
  source.onerror = () => source.close();
}

await load();
if (data.meta.status === 'running') watch();

addEventListener('pagehide', unwatch);
addEventListener('pageshow', async (e) => {
  if (!e.persisted) return;
  await load();
  if (data.meta.status === 'running') watch();
});

// ---------- Keyboard ----------
const onRanking = () => tabs[0].classList.contains('active') && !editing;
const nav = (delta) => (onRanking() ? cursor.move(delta) : pageScroll(delta, 0.3));
const withRow = (fn) => () => {
  const r = cursor.current();
  if (r && onRanking()) fn(r);
};
initKeys([
  { keys: 'j', desc: 'next candidate', hint: true, run: () => nav(1) },
  { keys: 'k', desc: 'previous candidate', hint: true, run: () => nav(-1) },
  { keys: 'gg', desc: 'first candidate / top', run: () => (onRanking() ? cursor.to(true) : scrollTo({ top: 0 })) },
  { keys: 'G', desc: 'last candidate / bottom', run: () => (onRanking() ? cursor.to(false) : scrollTo({ top: document.body.scrollHeight })) },
  { keys: 'Enter', label: 'Enter / o', desc: 'open candidate', hint: true, run: withRow((r) => r.querySelector('a')?.click()) },
  { keys: 'o', desc: 'open candidate', run: withRow((r) => r.querySelector('a')?.click()) },
  { keys: 'x', desc: 'select for compare', hint: true, run: withRow((r) => r.querySelector('[data-sel]')?.click()) },
  { keys: 'c', desc: 'compare selected', hint: true, run: () => !$('#compare').disabled && $('#compare').click() },
  { keys: '/', desc: 'search', hint: true, run: () => focusInput($('#q')) },
  { keys: '1', desc: 'Ranking tab', run: () => showTab(tabs[0]) },
  { keys: '2', desc: 'Rubric tab', run: () => showTab(tabs[1]) },
  { keys: '3', desc: 'Job description tab', run: () => showTab(tabs[2]) },
  { keys: 'h', desc: 'previous tab', hint: true, run: () => showTab(tabs[Math.max(0, tabs.findIndex((t) => t.classList.contains('active')) - 1)]) },
  { keys: 'l', desc: 'next tab', hint: true, run: () => showTab(tabs[Math.min(tabs.length - 1, tabs.findIndex((t) => t.classList.contains('active')) + 1)]) },
  { keys: 'e', desc: 'edit rubric', run: () => { showTab(tabs[1]); if (!$('#rubric-edit').hidden) $('#rubric-edit').click(); } },
  { keys: 's', desc: 'pause analysis', run: () => toggleState === 'running' && $('#run-toggle').click() },
  { keys: 'r', desc: 'resume / restart analysis', run: () => ['stopped', 'restart'].includes(toggleState) && $('#run-toggle').click() },
  { keys: 'u', desc: 'back to all analyses', hint: true, run: () => (location.href = '/') },
]);
