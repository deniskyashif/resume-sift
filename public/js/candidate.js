import { html, render, useEffect, useRef, useState } from './lib/html.js';
import {
  api,
  qs,
  errorMessage,
  smoothScroll,
  Header,
  ScoreRing,
  ScoreBar,
  RecBadge,
  Bullets,
  Tags,
  candName,
  isDone,
  allCriteria,
  capReason,
  verdictConflict,
  STATUS_ICON,
  REVIEW_LABEL,
  runUrl,
  candidateUrl,
  showToast,
} from './common.js';
import { useKeys, focusInput } from './keys.js';

/** @typedef {import('../../src/types.js').RunDetails} RunDetails */
/** @typedef {import('../../src/types.js').Rubric} Rubric */
/** @typedef {import('../../src/types.js').DoneCandidate} DoneCandidate */
/** @typedef {import('../../src/types.js').Review} Review */
/** @typedef {import('../../src/types.js').ReviewDecision} ReviewDecision */
/** @typedef {import('../../src/types.js').PresentationDimension} PresentationDimension */

const runId = qs('run') || '';
const cid = qs('c') || '';
const pdfUrl = `/api/runs/${runId}/pdf/${cid}`;

/** @type {Record<PresentationDimension, string>} */
const DIM_LABEL = {
  conciseness: 'Conciseness',
  structure: 'Structure',
  readability: 'Readability',
  impact: 'Impact',
  consistency: 'Consistency',
  ats: 'ATS-friendliness',
};
const LENGTH_LABEL = {
  too_short: 'Too short',
  appropriate: 'Appropriate length',
  slightly_long: 'Slightly long',
  too_long: 'Too long',
};
const SEV_ICON = { high: '🔴', medium: '🟠', low: '🟡' };
const SEV_LABEL = { high: 'High severity', medium: 'Medium severity', low: 'Low severity' };
const STATUS_LABEL = { met: 'Met', partial: 'Partially met', not_met: 'Not met' };

/**
 * An emoji icon hidden from screen readers, with a text label for them instead.
 * @param {{ icon: string, label: string }} props
 */
const Icon = ({ icon, label }) =>
  html`<span title=${label}><span aria-hidden="true">${icon}</span><span class="sr-only">${label}</span></span>`;

/** @param {string} text */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied');
  } catch (err) {
    showToast(`Copy failed: ${errorMessage(err)}`);
  }
}

/** @param {{ text: string, label: string }} props */
const CopyButton = ({ text, label }) =>
  html`<button type="button" class="copy-btn" title=${label} aria-label=${label} onClick=${() => copyText(text)}>
    Copy
  </button>`;

/**
 * The candidate order saved by the run page (filtered + sorted), if it includes this candidate.
 * @param {DoneCandidate[]} done
 * @returns {{ list: DoneCandidate[], filtered: boolean } | null}
 */
function storedOrder(done) {
  try {
    const raw = sessionStorage.getItem(`nav:${runId}`);
    if (!raw) {
      return null;
    }
    const { ids, filtered } = JSON.parse(raw);
    if (!Array.isArray(ids) || !ids.includes(cid)) {
      return null;
    }
    const byId = new Map(done.map((x) => [x.id, x]));
    const list = ids.map((id) => byId.get(id)).filter((x) => x !== undefined);
    return { list, filtered: !!filtered };
  } catch {
    return null;
  }
}
/** @type {Record<string, string>} */
const SEGMENTATION_NOTE = {
  resume_in_cover_letter:
    'No "Resume/CV" attachment found — the document uploaded as the cover letter was evaluated as the resume.',
  fallback: 'No labelled attachments found — the whole PDF was evaluated as the resume.',
};

/** @param {number[] | undefined} ps */
const pageList = (ps) =>
  ps?.length ? `${ps.length > 1 ? 'pages' : 'page'} ${ps[0]}${ps.length > 1 ? `–${ps.at(-1)}` : ''}` : '—';

/**
 * A page section that registers in the nav rail.
 * @param {{ id: string, nav: string, class?: string, cur: string | null, children?: any }} props
 */
const Section = ({ id, nav, class: cls = '', cur, children }) =>
  html`<section class="panel ${cls} ${cur === id ? 'kb-cur' : ''}" id=${id} data-nav=${nav}>${children}</section>`;

/** @param {{ c: DoneCandidate }} props */
function ScoreBreakdown({ c }) {
  if (c.presentationScore == null) {
    return html`<div>
      <b>Overall score ${c.score}/100</b> = job fit ${c.fitScore}/100 (how well the résumé matches the role's
      requirements)
    </div>`;
  }
  const w = c.presentationWeight ?? 0.15;
  return html`
    <div>
      <b>Overall score ${c.score}/100</b> = ${Math.round((1 - w) * 100)}% × job fit <b>${c.fitScore}/100</b> +
      ${Math.round(w * 100)}% × résumé presentation <b>${c.presentationScore}/10</b>
    </div>
    <div style="padding-left:12px">
      Job fit: weighted share of must-have and nice-to-have requirements met. Presentation: quality of the résumé itself
      (conciseness, structure, readability, impact, consistency, ATS-friendliness).
    </div>
  `;
}

/** @param {{ c: DoneCandidate, cur: string | null }} props */
function Summary({ c, cur }) {
  const p = c.profile;
  const e = c.evaluation;
  const contact = [
    p.email && html`✉ ${p.email} <${CopyButton} text=${p.email} label="Copy email" />`,
    p.phone && html`☎ ${p.phone} <${CopyButton} text=${p.phone} label="Copy phone" />`,
    p.location && `📍 ${p.location}`,
  ]
    .filter(Boolean)
    .map((x, i) => html`${i > 0 && '\u00a0\u00a0 '}${x}`);
  const mustNotMet = c.mustTotal - c.mustMet - c.mustPartial;
  return html`<${Section} id="s-summary" nav="Summary" cur=${cur}>
    <div class="row" style="align-items:flex-start;gap:20px">
      <${ScoreRing} score=${c.score} />
      <div style="flex:1;min-width:240px">
        <h1 style="margin-bottom:4px">${candName(c)} <${RecBadge} c=${c} /></h1>
        <div><b>${p.headline}</b></div>
        <div class="muted">
          ${[p.current_role, p.current_company].filter(Boolean).join(' @ ')}${p.total_years_experience ? ` · ${p.total_years_experience} years experience` : ''}
        </div>
        <div class="small muted" style="margin-top:4px">${contact}</div>
        ${
          p.links.length > 0 &&
          html`<div class="small" style="margin-top:4px">
            ${p.links.map((l, i) => html`${i > 0 && ' · '}<a href=${/^https?:/.test(l) ? l : 'https://' + l} target="_blank">${l}</a>`)}
          </div>`
        }
      </div>
    </div>
    <p style="margin-top:16px;font-size:15px">${e.fit_summary}</p>
    ${e.brief && html`<p class="small muted" style="margin-top:-6px"><b>Brief:</b> ${e.brief}</p>`}
    <div class="small muted" style="display:flex;flex-direction:column;gap:4px">
      <${ScoreBreakdown} c=${c} />
      <div>
        <b>Must-have requirements:</b>${' '}
        ${
          c.mustTotal
            ? `${c.mustMet} of ${c.mustTotal} fully met${c.mustPartial ? `, ${c.mustPartial} partially met` : ''}${mustNotMet > 0 ? `, ${mustNotMet} not met` : ''}`
            : 'none defined for this role'
        }
      </div>
      <div>
        <b>Nice-to-have requirements:</b>
        ${c.niceTotal ? `${c.niceMet} of ${c.niceTotal} met` : 'none defined for this role'}
      </div>
      ${c.rerankRationale && !c.tieBreak && html`<div>≈ ${c.rerankRationale}</div>`}
    </div>
    ${c.segmentation && SEGMENTATION_NOTE[c.segmentation] && html`<div class="small" style="margin-top:8px;color:var(--amber)">⚠️ ${SEGMENTATION_NOTE[c.segmentation]}</div>`}
    ${
      (c.ocrPages?.length ?? 0) > 0 &&
      html`<div class="small" style="margin-top:8px;color:var(--amber)">
        ⚠️ ${pageList(c.ocrPages)} ${(c.ocrPages?.length ?? 0) > 1 ? 'are scans' : 'is a scan'}: the text was read with
        OCR, so quotes may contain recognition errors and layout measurements are unavailable.
      </div>`
    }
  <//>`;
}

/** @param {DoneCandidate} c */
const label = (c) => `${candName(c)} (${Math.round(c.score)})`;

/**
 * Explains the candidate's position: score order, tie-breaks, disqualification and verdict caps.
 * @param {{ c: DoneCandidate, data: RunDetails, cur: string | null }} props
 */
function WhyRank({ c, data, cur }) {
  const rubric = data.rubric;
  const done = data.results.candidates.filter(isDone).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  const i = done.findIndex((x) => x.id === c.id);
  const above = done[i - 1];
  const below = done[i + 1];
  const qualified = done.filter((x) => !x.disqualified).length;
  const tb = c.tieBreak;
  let order;
  if (c.disqualified) {
    const triggered = (rubric?.dealbreakers || [])
      .filter((d) => c.triggeredDealbreakers?.includes(d.id))
      .map((d) => d.description);
    order = `Disqualified by a dealbreaker (${triggered.join('; ') || 'see below'}), so it is ranked below all ${qualified} qualified candidates, whatever its score.`;
  } else if (tb) {
    const others = tb.size - 1;
    order = html`Its score is within ${tb.margin} points of ${others} other candidate${others > 1 ? 's' : ''}, too close
      for the score to separate them, so the AI compared the group side by side and placed it${' '}
      <b>${tb.position} of ${tb.size}</b>${c.scoreRank ? ` (by score alone it would be #${c.scoreRank})` : ''}.
      ${tb.rationale && html`<blockquote>${tb.rationale}</blockquote>`}`;
  } else if (c.llmRank) {
    order = 'Placed by a side-by-side comparison of the top candidates (analysis created before tie-breaks).';
  } else {
    order = `Ordered by overall score: ${c.score}/100.`;
    if (c.evaluation.recommendation === 'no') {
      order += ' Candidates rated No are never moved by tie-breaks.';
    }
  }
  const cap = capReason(rubric, c);
  const conflict = verdictConflict(rubric, c);
  return html`<${Section} id="s-rank" nav="Why this rank" cur=${cur}>
    <h2>Why rank #${c.rank} of ${done.length}</h2>
    <div class="small" style="display:flex;flex-direction:column;gap:6px">
      <div>${order}</div>
      <div class="muted">
        ${above && html`Above: <a href=${candidateUrl(runId, above.id)}>${label(above)}</a>`} ${above && below && ' · '}
        ${below && html`Below: <a href=${candidateUrl(runId, below.id)}>${label(below)}</a>`}
      </div>
      ${cap && html`<div>${cap}</div>`} ${conflict && html`<div style="color:var(--amber)">⚑ ${conflict}</div>`}
    </div>
  <//>`;
}

/** @param {{ c: DoneCandidate, rubric: Rubric, cur: string | null }} props */
function Dealbreakers({ c, rubric, cur }) {
  const items = rubric.dealbreakers.map((d) => ({ d, ev: c.evaluation.dealbreakers.find((x) => x.id === d.id) }));
  const triggered = items.filter((x) => x.ev?.triggered).length;
  return html`<${Section}
    id="s-dealbreakers"
    nav="Dealbreakers"
    class="dealbreakers ${triggered ? 'triggered' : 'clear'}"
    cur=${cur}
  >
    <h2>
      ${triggered ? `⛔ ${triggered} dealbreaker${triggered > 1 ? 's' : ''} triggered` : '✅ No dealbreakers triggered'}
    </h2>
    ${items.map(
      ({ d, ev }) =>
        html`<div class="db-item">
          <span class="db-status ${ev?.triggered ? 'triggered' : 'clear'}"
            >${ev?.triggered ? 'Triggered' : 'Clear'}</span
          >
          <div>
            <div class="small muted">${d.description}</div>
            ${ev?.evidence && html`<div class="db-assessment">${ev.evidence}</div>`}
          </div>
        </div>`,
    )}
  <//>`;
}

/**
 * Review decision + notes, saved as you type.
 * @param {{ c: DoneCandidate, initial: Review | undefined, cur: string | null, api: { current: { setDecision?: (d: ReviewDecision) => void, notes?: HTMLTextAreaElement | null } } }} props
 */
function ReviewPanel({ c, initial, cur, api: handle }) {
  const [decision, setDecisionState] = useState(initial?.decision ?? null);
  const [status, setStatus] = useState(
    initial?.updatedAt ? `Saved ${new Date(initial.updatedAt).toLocaleString()}` : 'Keys: y / m / n to mark',
  );
  const notesRef = useRef(/** @type {HTMLTextAreaElement | null} */ (null));
  const timer = useRef(/** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined));
  const dirty = useRef(false);
  const url = `/api/runs/${runId}/reviews/${c.id}`;
  /** @param {ReviewDecision | null} d */
  const body = (d) => JSON.stringify({ decision: d, notes: notesRef.current?.value ?? '' });

  /** @param {ReviewDecision | null} d */
  async function save(d) {
    clearTimeout(timer.current);
    dirty.current = false;
    setStatus('Saving…');
    try {
      const { review } = await api(url, { method: 'PUT', body: body(d) });
      setStatus(review ? `Saved ${new Date(review.updatedAt).toLocaleString()}` : 'Cleared');
    } catch (err) {
      setStatus(`Save failed: ${errorMessage(err)}`);
    }
  }

  /** @param {ReviewDecision} d */
  const setDecision = (d) => {
    const next = decision === d ? null : d;
    setDecisionState(next);
    save(next);
  };
  handle.current = { setDecision, notes: notesRef.current };

  const latest = useRef(decision);
  latest.current = decision;
  useEffect(() => {
    handle.current.notes = notesRef.current;
    const flush = () => {
      if (dirty.current) {
        fetch(url, {
          method: 'PUT',
          keepalive: true,
          headers: { 'content-type': 'application/json' },
          body: body(latest.current),
        });
      }
    };
    addEventListener('beforeunload', flush);
    return () => removeEventListener('beforeunload', flush);
  }, []);

  return html`<${Section} id="s-review" nav="Your review" class="review-panel" cur=${cur}>
    <h2>📝 Your review</h2>
    <div class="decisions">
      ${Object.entries(REVIEW_LABEL).map(
        ([k, label]) =>
          html`<button
            type="button"
            data-decision=${k}
            class=${decision === k ? 'active' : ''}
            aria-pressed=${decision === k ? 'true' : 'false'}
            onClick=${() => setDecision(/** @type {ReviewDecision} */ (k))}
          >
            ${label}
          </button>`,
      )}
    </div>
    <textarea
      ref=${notesRef}
      maxlength="5000"
      placeholder="Brief notes about this candidate…"
      defaultValue=${initial?.notes || ''}
      onInput=${() => {
        dirty.current = true;
        setStatus('Unsaved…');
        clearTimeout(timer.current);
        timer.current = setTimeout(() => save(latest.current), 600);
      }}
      onBlur=${() => dirty.current && save(latest.current)}
    ></textarea>
    <div class="small muted" role="status" aria-live="polite">${status}</div>
  <//>`;
}

/** @param {{ c: DoneCandidate, rubric: Rubric, cur: string | null }} props */
function Requirements({ c, rubric, cur }) {
  const crit = allCriteria(rubric);
  const evalById = new Map(c.evaluation.criteria.map((x) => [x.id, x]));
  /** @param {'must_have' | 'nice_to_have'} type @param {string} title */
  const block = (type, title) => {
    const items = crit.filter((x) => x.type === type);
    if (!items.length) {
      return null;
    }
    return html`<h3 style="margin-top:12px">${title}</h3>
      ${items.map((r) => {
        const ev = evalById.get(r.id) || {
          status: /** @type {const} */ ('not_met'),
          evidence: '',
          comment: 'Not evaluated',
          source: undefined,
        };
        return html`<div class="crit">
          <div class="icon"><${Icon} icon=${STATUS_ICON[ev.status]} label=${STATUS_LABEL[ev.status]} /></div>
          <div>
            <div>
              <b>${r.description}</b> <span class="weight">· weight ${r.weight}</span>
              ${ev.source === 'cover_letter' && html` <span class="tag">from cover letter</span>`}
              ${ev.source === 'both' && html` <span class="tag">resume + cover letter</span>`}
            </div>
            <div class="small">${ev.comment}</div>
            ${ev.evidence && html`<blockquote>“${ev.evidence}”</blockquote>`}
          </div>
        </div>`;
      })}`;
  };
  return html`<${Section} id="s-requirements" nav="Requirements" cur=${cur}>
    <h2>Requirements breakdown</h2>
    ${block('must_have', 'Must have')} ${block('nice_to_have', 'Nice to have')}
  <//>`;
}

/** @param {{ c: DoneCandidate, cur: string | null }} props */
function PresentationPanel({ c, cur }) {
  const pr = c.presentation;
  const L = c.layout;
  if (!pr) {
    return null;
  }
  return html`<${Section} id="s-presentation" nav="Presentation" cur=${cur}>
    <h2>📄 Presentation <span class="muted" style="font-weight:normal">· ${c.presentationScore}/10</span></h2>
    <p>${pr.summary}</p>
    <div class="grid cols-2" style="gap:6px 24px">
      ${Object.entries(DIM_LABEL).map(([k, label]) => {
        const d = pr[/** @type {PresentationDimension} */ (k)];
        return html`<div title=${d?.comment}>
          <div class="small"><b>${label}</b> <span class="muted">${d?.comment}</span></div>
          <${ScoreBar} score=${(d?.score ?? 0) * 10} />
        </div>`;
      })}
    </div>
    <p class="small" style="margin-top:12px"><b>${LENGTH_LABEL[pr.length_verdict] || ''}</b> — ${pr.length_comment}</p>
    ${
      L &&
      html`<div class="small muted">
        ${L.pages} page(s) · ${L.words} words · ${L.bullets} bullets (avg ${L.avg_bullet_words} words,
        ${L.bullets_over_two_lines} over two lines) · ${' '}${L.dense_paragraphs} dense
        paragraph(s)${L.multi_column_pages ? ' · multi-column' : ''}${L.date_styles.length > 1 ? ` · mixed date formats (${L.date_styles.join(', ')})` : ''}
      </div>`
    }
    ${
      pr.issues.length > 0 &&
      html`<h3 style="margin-top:12px">Issues</h3>
        ${pr.issues.map(
          (i) =>
            html`<div class="crit">
              <div class="icon"><${Icon} icon=${SEV_ICON[i.severity]} label=${SEV_LABEL[i.severity]} /></div>
              <div>
                <b>${i.issue}</b> <span class="weight">· ${DIM_LABEL[i.dimension] || i.dimension}</span>
                ${i.example && html`<blockquote>“${i.example}”</blockquote>`}
              </div>
            </div>`,
        )}`
    }
    ${
      pr.positives.length > 0 &&
      html`<h3 style="margin-top:12px">Done well</h3>
        <${Bullets} class="small" items=${pr.positives} />`
    }
    ${pr.cover_letter_note && html`<p class="small" style="margin-top:12px"><b>Cover letter:</b> ${pr.cover_letter_note}</p>`}
  <//>`;
}

/** @param {{ c: DoneCandidate, cur: string | null }} props */
function ProfileSections({ c, cur }) {
  const p = c.profile;
  return html`
    <${Section} id="s-experience" nav="Experience" cur=${cur}>
      <h2>Experience</h2>
      ${p.summary && html`<p class="muted">${p.summary}</p>`}
      <div class="timeline">
        ${
          p.experience.length
            ? p.experience.map(
                (x) =>
                  html`<div class="item">
                    <b>${x.title}</b> · ${x.company}
                    <div class="small muted">${x.start}${x.end ? ' – ' + x.end : ''}</div>
                    <${Bullets} class="small" items=${x.highlights} />
                  </div>`,
              )
            : html`<div class="muted">No experience listed</div>`
        }
      </div>
    <//>
    <div class="grid cols-2">
      <${Section} id="s-education" nav="Education" cur=${cur}>
        <h2>Education</h2>
        ${
          p.education.length
            ? p.education.map(
                (ed) =>
                  html`<div style="margin-bottom:8px">
                    <b>${ed.degree}</b>
                    <div class="small muted">${ed.institution}${ed.year ? ' · ' + ed.year : ''}</div>
                  </div>`,
              )
            : html`<div class="muted">—</div>`
        }
        ${
          p.certifications.length > 0 &&
          html`<h3 style="margin-top:12px">Certifications</h3>
            <${Bullets} class="small" items=${p.certifications} />`
        }
      <//>
      <${Section} id="s-skills" nav="Skills" cur=${cur}>
        <h2>Skills</h2>
        <${Tags} items=${p.skills} />
        ${
          p.languages.length > 0 &&
          html`<h3 style="margin-top:12px">Languages</h3>
            <${Tags} items=${p.languages} />`
        }
      <//>
    </div>
  `;
}

/**
 * Dot navigation on the left edge, highlighting the section in view.
 * @param {{ sections: { id: string, nav: string }[], active: string | null }} props
 */
const NavRail = ({ sections, active }) =>
  html`<nav class="nav-rail" aria-label="Sections">
    ${sections.map(
      (s) =>
        html`<a
          href=${`#${s.id}`}
          class=${active === s.id ? 'active' : ''}
          aria-label=${s.nav}
          onClick=${(/** @type {MouseEvent} */ ev) => {
            ev.preventDefault();
            document.getElementById(s.id)?.scrollIntoView({ behavior: smoothScroll(), block: 'start' });
          }}
          ><i></i><span>${s.nav}</span></a
        >`,
    )}
  </nav>`;

/** @param {Element} el */
const inView = (el) => {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < innerHeight;
};

/** @param {{ data: RunDetails, c: DoneCandidate }} props */
function CandidatePage({ data, c }) {
  const rubric = /** @type {Rubric} */ (data.rubric);
  const ranked = data.results.candidates.filter(isDone);
  const stored = storedOrder(ranked);
  const order = stored?.list ?? ranked;
  const idx = order.findIndex((x) => x.id === c.id);
  const prev = order[idx - 1];
  const next = order[idx + 1];
  const position = stored?.filtered ? `${idx + 1} of ${order.length} (filtered)` : `Rank ${c.rank} of ${ranked.length}`;
  const review = useRef(
    /** @type {{ setDecision?: (d: ReviewDecision) => void, notes?: HTMLTextAreaElement | null }} */ ({}),
  );
  const [sections, setSections] = useState(/** @type {{ id: string, nav: string }[]} */ ([]));
  const [cur, setCur] = useState(/** @type {string | null} */ (null));
  const [active, setActive] = useState(/** @type {string | null} */ (null));

  // Sections are discovered after render so the rail always matches what is on the page.
  useEffect(() => {
    const els = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('section[data-nav]')]);
    setSections(els.map((s) => ({ id: s.id, nav: s.dataset.nav || '' })));
    const visible = new Set();
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((en) => (en.isIntersecting ? visible.add(en.target.id) : visible.delete(en.target.id)));
        setActive(els.find((s) => visible.has(s.id))?.id ?? null);
      },
      { rootMargin: '-10% 0px -60% 0px' },
    );
    els.forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, []);

  // The keyboard cursor wins over the observer while its section is on screen.
  const curEl = cur ? document.getElementById(cur) : null;
  const shownActive = curEl && inView(curEl) ? cur : active;

  /** @param {number} d */
  const hop = (d) => {
    const els = sections.map((s) => /** @type {HTMLElement} */ (document.getElementById(s.id)));
    let i = els.findIndex((el) => el.id === cur);
    if (i < 0 || !inView(els[i])) {
      const tops = els.map((s) => s.getBoundingClientRect().top - 16);
      i = Math.max(
        0,
        tops.findLastIndex((t) => t <= 4),
      );
    }
    i = Math.max(0, Math.min(els.length - 1, i + d));
    setCur(els[i].id);
    els[i].scrollIntoView({ behavior: smoothScroll(), block: 'start' });
  };
  /** @param {DoneCandidate | undefined} x */
  const go = (x) => x && (location.href = candidateUrl(runId, x.id));

  useKeys([
    { keys: 'j', desc: 'next section', hint: true, run: () => hop(1) },
    { keys: 'k', desc: 'previous section', hint: true, run: () => hop(-1) },
    { keys: 'gg', desc: 'first section', run: () => (setCur(null), scrollTo({ top: 0, behavior: smoothScroll() })) },
    {
      keys: 'G',
      desc: 'last section',
      run: () => (
        setCur(sections.at(-1)?.id ?? null),
        scrollTo({ top: document.documentElement.scrollHeight, behavior: smoothScroll() })
      ),
    },
    { keys: 'h', desc: 'previous candidate', hint: true, run: () => go(prev) },
    { keys: 'l', desc: 'next candidate', hint: true, run: () => go(next) },
    { keys: 'y', desc: 'mark Yes', hint: true, run: () => review.current.setDecision?.('yes') },
    { keys: 'm', desc: 'mark Maybe', hint: true, run: () => review.current.setDecision?.('maybe') },
    { keys: 'n', desc: 'mark No', hint: true, run: () => review.current.setDecision?.('no') },
    { keys: 'i', desc: 'edit notes', hint: true, run: () => focusInput(review.current.notes) },
    { keys: 'o', desc: 'open PDF', hint: true, run: () => window.open(pdfUrl, '_blank') },
    { keys: 'u', desc: 'back to ranking', hint: true, run: () => (location.href = runUrl(runId)) },
  ]);

  useEffect(() => {
    /** @param {KeyboardEvent} ev */
    const onKey = (ev) => {
      if (/** @type {HTMLElement} */ (ev.target).matches('input, textarea') || ev.metaKey || ev.ctrlKey || ev.altKey) {
        return;
      }
      if (ev.key === 'ArrowLeft') {
        go(prev);
      }
      if (ev.key === 'ArrowRight') {
        go(next);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /** @param {DoneCandidate | undefined} x @param {string} label */
  const navLink = (x, label) =>
    x ? html`<a class="btn" href=${candidateUrl(runId, x.id)}>${label}</a>` : html`<button disabled>${label}</button>`;
  const e = c.evaluation;

  return html`
    <div class="row" style="margin-bottom:16px">
      ${navLink(prev, '← Previous')} ${navLink(next, 'Next →')}
      <span class="muted">${position}</span>
      <span class="spacer"></span>
      <a class="btn" href=${pdfUrl} target="_blank">Open PDF ↗</a>
    </div>
    <div class="split">
      <div>
        <${Summary} c=${c} cur=${cur} />
        <${WhyRank} c=${c} data=${data} cur=${cur} />
        ${rubric.dealbreakers.length > 0 && html`<${Dealbreakers} c=${c} rubric=${rubric} cur=${cur} />`}
        <${ReviewPanel} c=${c} initial=${data.reviews[c.id]} cur=${cur} api=${review} />
        <div class="grid cols-2">
          <${Section} id="s-strengths" nav="Strengths" class="strengths" cur=${cur}
            ><h2>💪 Strengths</h2>
            <${Bullets} items=${e.strengths}
          /><//>
          <${Section} id="s-weaknesses" nav="Weaknesses" class="weaknesses" cur=${cur}
            ><h2>⚠️ Weaknesses / gaps</h2>
            <${Bullets} items=${e.weaknesses}
          /><//>
        </div>
        <${Requirements} c=${c} rubric=${rubric} cur=${cur} />
        <${PresentationPanel} c=${c} cur=${cur} />
        <${Section} id="s-questions" nav="Interview questions" cur=${cur}>
          <div class="row">
            <h2>🎤 Suggested interview questions</h2>
            <span class="spacer"></span>
            <${CopyButton}
              text=${e.interview_questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}
              label="Copy interview questions"
            />
          </div>
          <ol>
            ${e.interview_questions.map((q) => html`<li style="margin:6px 0">${q}</li>`)}
          </ol>
        <//>
        <${ProfileSections} c=${c} cur=${cur} />
        <div class="small muted">
          Source file: ${c.file} · Resume: ${pageList(c.resumePages)} · Cover letter:
          ${c.coverLetterIsResume ? 'same as resume (ignored)' : pageList(c.coverLetterPages)}
        </div>
      </div>
      <div class="pdf">
        <iframe src=${`${pdfUrl}#page=${c.resumePages?.[0] || 1}&view=FitH`} title="Resume PDF"></iframe>
      </div>
    </div>
    <${NavRail} sections=${sections} active=${shownActive} />
  `;
}

/** @param {{ error: string }} props */
function NotFound({ error }) {
  useKeys([{ keys: 'u', desc: 'back to ranking', hint: true, run: () => (location.href = runUrl(runId)) }]);
  return html`<div class="panel error">${error}</div>`;
}

function App() {
  const [data, setData] = useState(/** @type {RunDetails | null} */ (null));
  useEffect(() => {
    api(`/api/runs/${runId}`).then(setData);
  }, []);
  const c = data?.results.candidates.find((x) => x.id === cid);
  useEffect(() => {
    if (c && isDone(c)) {
      document.title = `${candName(c)} – ResumeSift`;
    }
  }, [c]);

  const crumbs = [
    { label: data?.meta.name || data?.meta.title || 'Analysis', href: runUrl(runId) },
    { label: c ? candName(c) : 'Candidate' },
  ];
  return html`
    <${Header} crumbs=${crumbs} />
    <main style="max-width:1600px">
      ${
        !data
          ? html`<div class="empty">Loading…</div>`
          : c && isDone(c)
            ? html`<${CandidatePage} data=${data} c=${c} />`
            : html`<${NotFound} error=${c?.error || 'Candidate not found'} />`
      }
    </main>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById('app')));
