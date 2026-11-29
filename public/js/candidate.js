import { api, $, qs, esc, header, scoreRing, scoreBar, recBadge, candName, allCriteria, STATUS_ICON, REVIEW_LABEL } from './common.js';
import { initKeys, focusInput } from './keys.js';

const runId = qs('run');
const cid = qs('c');
const { meta, rubric, results, reviews = {} } = await api(`/api/runs/${runId}`);
const ranked = results.candidates.filter((x) => x.status === 'done');
const idx = ranked.findIndex((x) => x.id === cid);
const c = results.candidates.find((x) => x.id === cid);

function scoreBreakdown(c) {
  if (c.presentationScore == null) return `<div><b>Overall score ${c.score}/100</b> = job fit ${c.fitScore}/100 (how well the résumé matches the role's requirements)</div>`;
  const w = c.presentationWeight ?? 0.15;
  const fitPct = Math.round((1 - w) * 100);
  const presPct = Math.round(w * 100);
  return `<div><b>Overall score ${c.score}/100</b> = ${fitPct}% × job fit <b>${c.fitScore}/100</b> + ${presPct}% × résumé presentation <b>${c.presentationScore}/10</b></div>
    <div style="padding-left:12px">Job fit: weighted share of must-have and nice-to-have requirements met. Presentation: quality of the résumé itself (conciseness, structure, readability, impact, consistency, ATS-friendliness).</div>`;
}

header([{ label: meta.name || meta.title || 'Analysis', href: `/run?id=${runId}` }, { label: c ? candName(c) : 'Candidate' }]);

if (!c || c.status !== 'done') {
  $('#content').innerHTML = `<div class="panel error">${c ? esc(c.error) : 'Candidate not found'}</div>`;
  initKeys([{ keys: 'u', desc: 'back to ranking', hint: true, run: () => (location.href = `/run?id=${runId}`) }]);
} else {
  document.title = `${candName(c)} – ResumeSift`;
  const p = c.profile;
  const e = c.evaluation;
  const crit = allCriteria(rubric);
  const evalById = new Map(e.criteria.map((x) => [x.id, x]));
  const prev = ranked[idx - 1];
  const next = ranked[idx + 1];
  const navLink = (x, label) => (x ? `<a class="btn" href="/candidate?run=${runId}&c=${x.id}">${label}</a>` : `<button disabled>${label}</button>`);

  const critBlock = (type, title) => {
    const items = crit.filter((x) => x.type === type);
    if (!items.length) return '';
    return `<h3 style="margin-top:12px">${title}</h3>${items
      .map((r) => {
        const ev = evalById.get(r.id) || { status: 'not_met', evidence: '', comment: 'Not evaluated' };
        return `<div class="crit"><div class="icon">${STATUS_ICON[ev.status]}</div><div>
          <div><b>${esc(r.description)}</b> <span class="weight">· weight ${r.weight}</span>${ev.source === 'cover_letter' ? ' <span class="tag">from cover letter</span>' : ev.source === 'both' ? ' <span class="tag">resume + cover letter</span>' : ''}</div>
          <div class="small">${esc(ev.comment)}</div>
          ${ev.evidence ? `<blockquote>“${esc(ev.evidence)}”</blockquote>` : ''}</div></div>`;
      })
      .join('')}`;
  };

  const dbItems = rubric.dealbreakers.map((d) => ({ d, ev: e.dealbreakers.find((x) => x.id === d.id) }));
  const dbTriggered = dbItems.filter((x) => x.ev?.triggered).length;
  const dealbreakers = dbItems.length
    ? `<section class="panel dealbreakers ${dbTriggered ? 'triggered' : 'clear'}" id="s-dealbreakers" data-nav="Dealbreakers">
        <h2>${dbTriggered ? `⛔ ${dbTriggered} dealbreaker${dbTriggered > 1 ? 's' : ''} triggered` : '✅ No dealbreakers triggered'}</h2>
        ${dbItems
          .map(({ d, ev }) => `<div class="db-item">
            <span class="db-status ${ev?.triggered ? 'triggered' : 'clear'}">${ev?.triggered ? 'Triggered' : 'Clear'}</span>
            <div>
              <div class="small muted">${esc(d.description)}</div>
              ${ev?.evidence ? `<div class="db-assessment">${esc(ev.evidence)}</div>` : ''}
            </div>
          </div>`)
          .join('')}
      </section>`
    : '';

  const contact = [p.email && `✉ ${esc(p.email)}`, p.phone && `☎ ${esc(p.phone)}`, p.location && `📍 ${esc(p.location)}`].filter(Boolean).join(' &nbsp; ');

  const pr = c.presentation;
  const DIM_LABEL = { conciseness: 'Conciseness', structure: 'Structure', readability: 'Readability', impact: 'Impact', consistency: 'Consistency', ats: 'ATS-friendliness' };
  const LENGTH_LABEL = { too_short: 'Too short', appropriate: 'Appropriate length', slightly_long: 'Slightly long', too_long: 'Too long' };
  const SEV_ICON = { high: '🔴', medium: '🟠', low: '🟡' };
  const L = c.layout;
  const presentationPanel = pr
    ? `<section class="panel" id="s-presentation" data-nav="Presentation">
        <h2>📄 Presentation <span class="muted" style="font-weight:normal">· ${c.presentationScore}/10</span></h2>
        <p>${esc(pr.summary)}</p>
        <div class="grid cols-2" style="gap:6px 24px">${Object.entries(DIM_LABEL)
          .map(([k, label]) => `<div title="${esc(pr[k]?.comment)}"><div class="small"><b>${label}</b> <span class="muted">${esc(pr[k]?.comment)}</span></div>${scoreBar((pr[k]?.score ?? 0) * 10)}</div>`)
          .join('')}</div>
        <p class="small" style="margin-top:12px"><b>${LENGTH_LABEL[pr.length_verdict] || ''}</b> — ${esc(pr.length_comment)}</p>
        ${L ? `<div class="small muted">${L.pages} page(s) · ${L.words} words · ${L.bullets} bullets (avg ${L.avg_bullet_words} words, ${L.bullets_over_two_lines} over two lines) · ${L.dense_paragraphs} dense paragraph(s)${L.multi_column_pages ? ` · multi-column` : ''}${L.date_styles.length > 1 ? ` · mixed date formats (${esc(L.date_styles.join(', '))})` : ''}</div>` : ''}
        ${pr.issues.length ? `<h3 style="margin-top:12px">Issues</h3>${pr.issues
          .map((i) => `<div class="crit"><div class="icon">${SEV_ICON[i.severity]}</div><div><b>${esc(i.issue)}</b> <span class="weight">· ${esc(DIM_LABEL[i.dimension] || i.dimension)}</span>${i.example ? `<blockquote>“${esc(i.example)}”</blockquote>` : ''}</div></div>`)
          .join('')}` : ''}
        ${pr.positives.length ? `<h3 style="margin-top:12px">Done well</h3><ul class="bullets small">${pr.positives.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${pr.cover_letter_note ? `<p class="small" style="margin-top:12px"><b>Cover letter:</b> ${esc(pr.cover_letter_note)}</p>` : ''}
      </section>`
    : '';
  const SEGMENTATION_NOTE = {
    resume_in_cover_letter: 'No "Resume/CV" attachment found — the document uploaded as the cover letter was evaluated as the resume.',
    fallback: 'No labelled attachments found — the whole PDF was evaluated as the resume.',
  };
  const pageList = (ps) => (ps?.length ? `${ps.length > 1 ? 'pages' : 'page'} ${ps[0]}${ps.length > 1 ? `–${ps.at(-1)}` : ''}` : '—');
  const review = { ...(reviews[c.id] || {}) };
  const docNote = `Resume: ${pageList(c.resumePages)} · Cover letter: ${c.coverLetterIsResume ? 'same as resume (ignored)' : pageList(c.coverLetterPages)}`;

  $('#content').innerHTML = `
  <div class="row" style="margin-bottom:16px">
    ${navLink(prev, '← Previous')} ${navLink(next, 'Next →')}
    <span class="muted">Rank ${c.rank} of ${ranked.length}</span>
    <span class="spacer"></span>
    <a class="btn" href="/api/runs/${runId}/pdf/${c.id}" target="_blank">Open PDF ↗</a>
  </div>
  <div class="split">
    <div>
      <section class="panel" id="s-summary" data-nav="Summary">
        <div class="row" style="align-items:flex-start;gap:20px">
          ${scoreRing(c.score)}
          <div style="flex:1;min-width:240px">
            <h1 style="margin-bottom:4px">${esc(candName(c))} ${recBadge(c)}</h1>
            <div><b>${esc(p.headline)}</b></div>
            <div class="muted">${esc([p.current_role, p.current_company].filter(Boolean).join(' @ '))}${p.total_years_experience ? ` · ${p.total_years_experience} years experience` : ''}</div>
            <div class="small muted" style="margin-top:4px">${contact}</div>
            ${p.links.length ? `<div class="small" style="margin-top:4px">${p.links.map((l) => `<a href="${esc(/^https?:/.test(l) ? l : 'https://' + l)}" target="_blank">${esc(l)}</a>`).join(' · ')}</div>` : ''}
          </div>
        </div>
        <p style="margin-top:16px;font-size:15px">${esc(e.fit_summary)}</p>
        ${e.brief ? `<p class="small muted" style="margin-top:-6px"><b>Brief:</b> ${esc(e.brief)}</p>` : ''}
        <div class="small muted" style="display:flex;flex-direction:column;gap:4px">
          ${scoreBreakdown(c)}
          <div><b>Must-have requirements:</b> ${c.mustTotal ? `${c.mustMet} of ${c.mustTotal} fully met${c.mustPartial ? `, ${c.mustPartial} partially met` : ''}${c.mustTotal - c.mustMet - c.mustPartial > 0 ? `, ${c.mustTotal - c.mustMet - c.mustPartial} not met` : ''}` : 'none defined for this role'}</div>
          <div><b>Nice-to-have requirements:</b> ${c.niceTotal ? `${c.niceMet} of ${c.niceTotal} met` : 'none defined for this role'}</div>
          ${c.rerankRationale ? `<div>★ ${esc(c.rerankRationale)}</div>` : ''}
        </div>
        ${SEGMENTATION_NOTE[c.segmentation] ? `<div class="small" style="margin-top:8px;color:var(--amber)">⚠️ ${SEGMENTATION_NOTE[c.segmentation]}</div>` : ''}
      </section>

      ${dealbreakers}

      <section class="panel review-panel" id="s-review" data-nav="Your review">
        <h2>📝 Your review</h2>
        <div class="decisions">${Object.entries(REVIEW_LABEL)
          .map(([k, label]) => `<button type="button" data-decision="${k}" class="${review.decision === k ? 'active' : ''}">${label}</button>`)
          .join('')}</div>
        <textarea id="review-notes" maxlength="5000" placeholder="Brief notes about this candidate…">${esc(review.notes || '')}</textarea>
        <div class="small muted" id="review-status">${review.updatedAt ? `Saved ${new Date(review.updatedAt).toLocaleString()}` : 'Keys: y / m / n to mark'}</div>
      </section>

      <div class="grid cols-2">
        <section class="panel strengths" id="s-strengths" data-nav="Strengths"><h2>💪 Strengths</h2><ul class="bullets">${e.strengths.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>
        <section class="panel weaknesses" id="s-weaknesses" data-nav="Weaknesses"><h2>⚠️ Weaknesses / gaps</h2><ul class="bullets">${e.weaknesses.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>
      </div>

      <section class="panel" id="s-requirements" data-nav="Requirements">
        <h2>Requirements breakdown</h2>
        ${critBlock('must_have', 'Must have')}
        ${critBlock('nice_to_have', 'Nice to have')}
      </section>

      ${presentationPanel}

      <section class="panel" id="s-questions" data-nav="Interview questions">
        <h2>🎤 Suggested interview questions</h2>
        <ol>${e.interview_questions.map((q) => `<li style="margin:6px 0">${esc(q)}</li>`).join('')}</ol>
      </section>

      <section class="panel" id="s-experience" data-nav="Experience">
        <h2>Experience</h2>
        ${p.summary ? `<p class="muted">${esc(p.summary)}</p>` : ''}
        <div class="timeline">${p.experience
          .map(
            (x) => `<div class="item"><b>${esc(x.title)}</b> · ${esc(x.company)}
              <div class="small muted">${esc(x.start)}${x.end ? ' – ' + esc(x.end) : ''}</div>
              <ul class="bullets small">${x.highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></div>`,
          )
          .join('') || '<div class="muted">No experience listed</div>'}</div>
      </section>

      <div class="grid cols-2">
        <section class="panel" id="s-education" data-nav="Education"><h2>Education</h2>${p.education.map((ed) => `<div style="margin-bottom:8px"><b>${esc(ed.degree)}</b><div class="small muted">${esc(ed.institution)}${ed.year ? ' · ' + esc(ed.year) : ''}</div></div>`).join('') || '<div class="muted">—</div>'}
          ${p.certifications.length ? `<h3 style="margin-top:12px">Certifications</h3><ul class="bullets small">${p.certifications.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</section>
        <section class="panel" id="s-skills" data-nav="Skills"><h2>Skills</h2>${p.skills.map((s) => `<span class="tag">${esc(s)}</span>`).join('')}
          ${p.languages.length ? `<h3 style="margin-top:12px">Languages</h3>${p.languages.map((s) => `<span class="tag">${esc(s)}</span>`).join('')}` : ''}</section>
      </div>
      <div class="small muted">Source file: ${esc(c.file)} · ${docNote}</div>
    </div>
    <div class="pdf"><iframe src="/api/runs/${runId}/pdf/${c.id}#page=${c.resumePages?.[0] || 1}&view=FitH" title="Resume PDF"></iframe></div>
  </div>`;

  const sections = [...document.querySelectorAll('#content section[data-nav]')];
  const rail = document.createElement('nav');
  rail.className = 'nav-rail';
  rail.setAttribute('aria-label', 'Sections');
  rail.innerHTML = sections.map((s) => `<a href="#${s.id}" data-target="${s.id}" aria-label="${esc(s.dataset.nav)}"><i></i><span>${esc(s.dataset.nav)}</span></a>`).join('');
  document.body.append(rail);
  const links = new Map([...rail.querySelectorAll('a')].map((a) => [a.dataset.target, a]));
  const visible = new Set();
  let cur = -1;
  const inView = (s) => {
    const r = s.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight;
  };
  const setActive = () => {
    const act = (cur >= 0 && inView(sections[cur]) ? sections[cur] : null) || sections.find((s) => visible.has(s.id));
    links.forEach((a, id) => a.classList.toggle('active', act?.id === id));
  };
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => (en.isIntersecting ? visible.add(en.target.id) : visible.delete(en.target.id)));
    setActive();
  }, { rootMargin: '-10% 0px -60% 0px' });
  sections.forEach((s) => io.observe(s));
  rail.addEventListener('click', (ev) => {
    const a = ev.target.closest('a');
    if (!a) return;
    ev.preventDefault();
    document.getElementById(a.dataset.target).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  });

  const statusEl = $('#review-status');
  const notesEl = $('#review-notes');
  let saveTimer;
  const saveReview = async () => {
    clearTimeout(saveTimer);
    statusEl.textContent = 'Saving…';
    try {
      const { review: saved } = await api(`/api/runs/${runId}/reviews/${c.id}`, {
        method: 'PUT',
        body: JSON.stringify({ decision: review.decision || null, notes: notesEl.value }),
      });
      statusEl.textContent = saved ? `Saved ${new Date(saved.updatedAt).toLocaleString()}` : 'Cleared';
    } catch (err) {
      statusEl.textContent = `Save failed: ${err.message}`;
    }
  };
  const setDecision = (d) => {
    review.decision = review.decision === d ? null : d;
    document.querySelectorAll('.review-panel [data-decision]').forEach((b) => b.classList.toggle('active', b.dataset.decision === review.decision));
    saveReview();
  };
  document.querySelectorAll('.review-panel [data-decision]').forEach((b) => b.addEventListener('click', () => setDecision(b.dataset.decision)));
  notesEl.addEventListener('input', () => {
    statusEl.textContent = 'Unsaved…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveReview, 600);
  });
  notesEl.addEventListener('blur', () => statusEl.textContent === 'Unsaved…' && saveReview());
  window.addEventListener('beforeunload', () => {
    if (statusEl.textContent === 'Unsaved…') {
      fetch(`/api/runs/${runId}/reviews/${c.id}`, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: review.decision || null, notes: notesEl.value }) });
    }
  });

  const go = (x) => x && (location.href = `/candidate?run=${runId}&c=${x.id}`);
  const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  const hop = (d) => {
    if (cur < 0 || !inView(sections[cur])) {
      const tops = sections.map((s) => s.getBoundingClientRect().top - 16);
      cur = Math.max(0, tops.findLastIndex((t) => t <= 4));
    }
    cur = Math.max(0, Math.min(sections.length - 1, cur + d));
    sections.forEach((s, i) => s.classList.toggle('kb-cur', i === cur));
    sections[cur].scrollIntoView({ behavior: smooth(), block: 'start' });
    setActive();
  };
  initKeys([
    { keys: 'j', desc: 'next section', hint: true, run: () => hop(1) },
    { keys: 'k', desc: 'previous section', hint: true, run: () => hop(-1) },
    { keys: 'gg', desc: 'first section', run: () => { cur = -1; scrollTo({ top: 0, behavior: smooth() }); } },
    { keys: 'G', desc: 'last section', run: () => { cur = sections.length - 1; sections.forEach((x, i) => x.classList.toggle('kb-cur', i === cur)); scrollTo({ top: document.documentElement.scrollHeight, behavior: smooth() }); setActive(); } },
    { keys: 'h', desc: 'previous candidate', hint: true, run: () => go(prev) },
    { keys: 'l', desc: 'next candidate', hint: true, run: () => go(next) },
    { keys: 'y', desc: 'mark Yes', hint: true, run: () => setDecision('yes') },
    { keys: 'm', desc: 'mark Maybe', hint: true, run: () => setDecision('maybe') },
    { keys: 'n', desc: 'mark No', hint: true, run: () => setDecision('no') },
    { keys: 'i', desc: 'edit notes', hint: true, run: () => focusInput(notesEl) },
    { keys: 'o', desc: 'open PDF', hint: true, run: () => window.open(`/api/runs/${runId}/pdf/${c.id}`, '_blank') },
    { keys: 'u', desc: 'back to ranking', hint: true, run: () => (location.href = `/run?id=${runId}`) },
  ]);
  document.addEventListener('keydown', (ev) => {
    if (ev.target.matches('input, textarea') || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === 'ArrowLeft') go(prev);
    if (ev.key === 'ArrowRight') go(next);
  });
}
