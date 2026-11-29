import { api, $, qs, esc, header, scoreRing, recBadge, candName, allCriteria, STATUS_ICON } from './common.js';
import { initKeys, pageScroll } from './keys.js';

const runId = qs('run');
const ids = (qs('ids') || '').split(',').filter(Boolean);
const { meta, rubric, results } = await api(`/api/runs/${runId}`);
header([{ label: meta.name || meta.title || 'Analysis', href: `/run?id=${runId}` }, { label: 'Compare' }]);

const cs = ids.map((id) => results.candidates.find((c) => c.id === id && c.status === 'done')).filter(Boolean);
if (cs.length < 2) {
  $('#content').innerHTML = '<div class="panel empty">Select at least 2 candidates on the ranking page.</div>';
} else {
  const crit = allCriteria(rubric);
  const cell = (c, critId) => {
    const ev = c.evaluation.criteria.find((x) => x.id === critId);
    return `<td title="${esc(ev?.comment || '')}${ev?.evidence ? `\n\n“${esc(ev.evidence)}”` : ''}">${STATUS_ICON[ev?.status || 'not_met']}</td>`;
  };
  const list = (items) => `<ul class="bullets small" style="text-align:left">${items.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`;

  $('#content').innerHTML = `
  <section class="panel" style="overflow-x:auto">
    <table class="matrix">
      <thead><tr><th></th>${cs
        .map(
          (c) => `<th style="min-width:220px"><div style="display:grid;justify-items:center;gap:6px">${scoreRing(c.score)}
            <a href="/candidate?run=${runId}&c=${c.id}"><b>${esc(candName(c))}</b></a>
            <div class="small muted">#${c.rank} · ${esc(c.profile.current_role || c.profile.headline)}</div>${recBadge(c)}</div></th>`,
        )
        .join('')}</tr></thead>
      <tbody>
        <tr><td><b>Experience</b></td>${cs.map((c) => `<td>${c.profile.total_years_experience || '—'} years</td>`).join('')}</tr>
        <tr><td><b>Job fit</b></td>${cs.map((c) => `<td>${c.fitScore ?? '—'}</td>`).join('')}</tr>
        <tr><td><b>📄 Presentation</b></td>${cs.map((c) => `<td title="${esc(c.presentation?.summary || '')}">${c.presentationScore != null ? `${c.presentationScore}/10` : '—'}</td>`).join('')}</tr>
        <tr><td><b>Must-haves met</b></td>${cs.map((c) => `<td>${c.mustMet}/${c.mustTotal}${c.mustPartial ? ` (+${c.mustPartial} partial)` : ''}</td>`).join('')}</tr>
        <tr><td colspan="${cs.length + 1}"><h3 style="margin:8px 0 0">Must have</h3></td></tr>
        ${crit.filter((x) => x.type === 'must_have').map((r) => `<tr><td>${esc(r.description)} <span class="weight">w${r.weight}</span></td>${cs.map((c) => cell(c, r.id)).join('')}</tr>`).join('')}
        <tr><td colspan="${cs.length + 1}"><h3 style="margin:8px 0 0">Nice to have</h3></td></tr>
        ${crit.filter((x) => x.type === 'nice_to_have').map((r) => `<tr><td>${esc(r.description)} <span class="weight">w${r.weight}</span></td>${cs.map((c) => cell(c, r.id)).join('')}</tr>`).join('')}
        <tr><td><b>Fit summary</b></td>${cs.map((c) => `<td class="small" style="text-align:left;vertical-align:top">${esc(c.evaluation.fit_summary)}</td>`).join('')}</tr>
        <tr><td><b>💪 Strengths</b></td>${cs.map((c) => `<td style="vertical-align:top">${list(c.evaluation.strengths)}</td>`).join('')}</tr>
        <tr><td><b>⚠️ Weaknesses</b></td>${cs.map((c) => `<td style="vertical-align:top">${list(c.evaluation.weaknesses)}</td>`).join('')}</tr>
        <tr><td><b>📄 Presentation issues</b></td>${cs.map((c) => `<td style="vertical-align:top">${list((c.presentation?.issues || []).slice(0, 4).map((i) => i.issue))}</td>`).join('')}</tr>
        <tr><td><b>Key skills</b></td>${cs.map((c) => `<td style="text-align:left;vertical-align:top">${c.profile.skills.slice(0, 12).map((s) => `<span class="tag">${esc(s)}</span>`).join('')}</td>`).join('')}</tr>
      </tbody>
    </table>
    <div class="small muted" style="margin-top:8px">Hover a ✅/⚠️/❌ cell to see the evidence.</div>
  </section>`;
}

const back = () => (location.href = `/run?id=${runId}`);
const wrap = document.querySelector('section.panel');
initKeys([
  { keys: 'j', desc: 'scroll down', hint: true, run: () => pageScroll(1, 0.3) },
  { keys: 'k', desc: 'scroll up', hint: true, run: () => pageScroll(-1, 0.3) },
  { keys: 'h', desc: 'scroll left', hint: true, run: () => wrap?.scrollBy({ left: -240, behavior: 'smooth' }) },
  { keys: 'l', desc: 'scroll right', hint: true, run: () => wrap?.scrollBy({ left: 240, behavior: 'smooth' }) },
  { keys: 'gg', desc: 'top', run: () => scrollTo({ top: 0 }) },
  { keys: 'G', desc: 'bottom', run: () => scrollTo({ top: document.body.scrollHeight }) },
  { keys: 'u', desc: 'back to ranking', hint: true, run: back },
]);
