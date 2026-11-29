import { html, render, useEffect, useRef, useState } from './lib/html.js';
import {
  api,
  qs,
  Header,
  ScoreRing,
  RecBadge,
  Bullets,
  Tags,
  candName,
  isDone,
  allCriteria,
  STATUS_ICON,
  runUrl,
  candidateUrl,
} from './common.js';
import { useKeys, pageScroll } from './keys.js';

/** @typedef {import('../../src/types.js').RunDetails} RunDetails */
/** @typedef {import('../../src/types.js').Rubric} Rubric */
/** @typedef {import('../../src/types.js').DoneCandidate} DoneCandidate */

const runId = qs('run') || '';
const ids = (qs('ids') || '').split(',').filter(Boolean);

/** @param {{ c: DoneCandidate, critId: string }} props */
function CriterionCell({ c, critId }) {
  const ev = c.evaluation.criteria.find((x) => x.id === critId);
  return html`<td title=${`${ev?.comment || ''}${ev?.evidence ? `\n\n“${ev.evidence}”` : ''}`}>
    ${STATUS_ICON[ev?.status || 'not_met']}
  </td>`;
}

/** @param {{ rubric: Rubric, cs: DoneCandidate[] }} props */
function Matrix({ rubric, cs }) {
  const crit = allCriteria(rubric);
  /** @param {string} label @param {(c: DoneCandidate) => any} cell */
  const row = (label, cell) =>
    html`<tr>
      <td><b>${label}</b></td>
      ${cs.map(cell)}
    </tr>`;
  const top = 'vertical-align:top';
  /** @param {'must_have' | 'nice_to_have'} type @param {string} title */
  const critRows = (type, title) => html`
    <tr>
      <td colspan=${cs.length + 1}><h3 style="margin:8px 0 0">${title}</h3></td>
    </tr>
    ${crit
      .filter((x) => x.type === type)
      .map(
        (r) =>
          html`<tr>
            <td>${r.description} <span class="weight">w${r.weight}</span></td>
            ${cs.map((c) => html`<${CriterionCell} c=${c} critId=${r.id} />`)}
          </tr>`,
      )}
  `;
  return html`<table class="matrix">
    <thead>
      <tr>
        <th></th>
        ${cs.map(
          (c) =>
            html`<th style="min-width:220px">
              <div style="display:grid;justify-items:center;gap:6px">
                <${ScoreRing} score=${c.score} />
                <a href=${candidateUrl(runId, c.id)}><b>${candName(c)}</b></a>
                <div class="small muted">#${c.rank} · ${c.profile.current_role || c.profile.headline}</div>
                <${RecBadge} c=${c} />
              </div>
            </th>`,
        )}
      </tr>
    </thead>
    <tbody>
      ${row('Experience', (c) => html`<td>${c.profile.total_years_experience || '—'} years</td>`)}
      ${row('Job fit', (c) => html`<td>${c.fitScore ?? '—'}</td>`)}
      ${row('📄 Presentation', (c) => html`<td title=${c.presentation?.summary || ''}>${c.presentationScore != null ? `${c.presentationScore}/10` : '—'}</td>`)}
      ${row('Must-haves met', (c) => html`<td>${c.mustMet}/${c.mustTotal}${c.mustPartial ? ` (+${c.mustPartial} partial)` : ''}</td>`)}
      ${critRows('must_have', 'Must have')} ${critRows('nice_to_have', 'Nice to have')}
      ${row('Fit summary', (c) => html`<td class="small" style="text-align:left;${top}">${c.evaluation.fit_summary}</td>`)}
      ${row('💪 Strengths', (c) => html`<td style=${top}><${Bullets} class="small" items=${c.evaluation.strengths} /></td>`)}
      ${row('⚠️ Weaknesses', (c) => html`<td style=${top}><${Bullets} class="small" items=${c.evaluation.weaknesses} /></td>`)}
      ${row('📄 Presentation issues', (c) => html`<td style=${top}><${Bullets} class="small" items=${(c.presentation?.issues || []).slice(0, 4).map((i) => i.issue)} /></td>`)}
      ${row('Key skills', (c) => html`<td style="text-align:left;${top}"><${Tags} items=${c.profile.skills.slice(0, 12)} /></td>`)}
    </tbody>
  </table>`;
}

function App() {
  const [data, setData] = useState(/** @type {RunDetails | null} */ (null));
  const wrap = useRef(/** @type {HTMLElement | null} */ (null));
  useEffect(() => {
    api(`/api/runs/${runId}`).then(setData);
  }, []);

  useKeys([
    { keys: 'j', desc: 'scroll down', hint: true, run: () => pageScroll(1, 0.3) },
    { keys: 'k', desc: 'scroll up', hint: true, run: () => pageScroll(-1, 0.3) },
    {
      keys: 'h',
      desc: 'scroll left',
      hint: true,
      run: () => wrap.current?.scrollBy({ left: -240, behavior: 'smooth' }),
    },
    {
      keys: 'l',
      desc: 'scroll right',
      hint: true,
      run: () => wrap.current?.scrollBy({ left: 240, behavior: 'smooth' }),
    },
    { keys: 'gg', desc: 'top', run: () => scrollTo({ top: 0 }) },
    { keys: 'G', desc: 'bottom', run: () => scrollTo({ top: document.body.scrollHeight }) },
    { keys: 'u', desc: 'back to ranking', hint: true, run: () => (location.href = runUrl(runId)) },
  ]);

  const cs = /** @type {DoneCandidate[]} */ (
    ids.map((id) => data?.results.candidates.find((c) => c.id === id && isDone(c))).filter(Boolean)
  );
  let content;
  if (!data) {
    content = html`<div class="empty">Loading…</div>`;
  } else if (cs.length < 2 || !data.rubric) {
    content = html`<div class="panel empty">Select at least 2 candidates on the ranking page.</div>`;
  } else {
    content = html`<section class="panel" style="overflow-x:auto" ref=${wrap}>
      <${Matrix} rubric=${data.rubric} cs=${cs} />
      <div class="small muted" style="margin-top:8px">Hover a ✅/⚠️/❌ cell to see the evidence.</div>
    </section>`;
  }

  return html`
    <${Header}
      crumbs=${[{ label: data?.meta.name || data?.meta.title || 'Analysis', href: runUrl(runId) }, { label: 'Compare' }]}
    />
    <main style="max-width:1600px">
      <h1>Compare candidates</h1>
      ${content}
    </main>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById('app')));
