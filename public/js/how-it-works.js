import { html, render } from './lib/html.js';
import { Header } from './common.js';
import { useKeys } from './keys.js';

const AI = html`<span class="badge kind-ai">AI</span>`;
const CODE = html`<span class="badge kind-code">Code</span>`;

/**
 * @typedef {{
 *   step: string,
 *   kind: 'ai' | 'code' | 'both',
 *   what: string,
 * }} Step
 */

/** @type {Step[]} */
const STEPS = [
  {
    step: 'Split the PDF into documents',
    kind: 'code',
    what: 'Pages are assigned to the resume, cover letter or ignored sections (questionnaire, form data) from the labels at the top of each page.',
  },
  {
    step: 'Read scanned pages (OCR)',
    kind: 'ai',
    what: 'Only resume or cover-letter pages with an image and almost no text are transcribed by the model.',
  },
  {
    step: 'Measure layout',
    kind: 'code',
    what: 'Page count, word density, font sizes, bullets, walls of text, columns, date formats and contact details are computed from the PDF.',
  },
  {
    step: 'Build the rubric',
    kind: 'ai',
    what: 'The job description is turned into weighted must-haves, nice-to-haves and dealbreakers. You can edit the rubric.',
  },
  {
    step: 'Extract the profile',
    kind: 'ai',
    what: 'Roles, skills, education and years of experience are read from the resume.',
  },
  {
    step: 'Judge each criterion',
    kind: 'ai',
    what: 'Each criterion is marked met, partial or not met, with a quote from the resume or cover letter as evidence.',
  },
  {
    step: 'Assess presentation',
    kind: 'ai',
    what: 'The model scores six dimensions (conciseness, structure, readability, impact, consistency, ATS) from 0 to 10, using the layout measurements as facts.',
  },
  {
    step: 'Compute scores',
    kind: 'code',
    what: 'Fit score, presentation score and the final score are calculated with fixed formulas.',
  },
  {
    step: 'Cap the recommendation',
    kind: 'both',
    what: 'The model proposes a recommendation; code caps it when critical must-haves are not met.',
  },
  {
    step: 'Rank candidates',
    kind: 'code',
    what: 'Candidates are sorted by score. Disqualified candidates go last.',
  },
  {
    step: 'Break near-ties',
    kind: 'ai',
    what: 'Candidates within the tie margin are compared side by side by the model and reordered only within their group. They are marked ≈ in the ranking.',
  },
];

/** @param {Step['kind']} kind */
const kindBadge = (kind) => {
  if (kind === 'ai') {
    return AI;
  }
  if (kind === 'code') {
    return CODE;
  }
  return html`${AI} ${CODE}`;
};

function App() {
  useKeys([]);
  return html`
    <${Header} crumbs=${[{ label: 'How it works' }]} />
    <main>
      <section class="panel">
        <h1>How it works</h1>
        <p>
          ResumeSift helps you screen resumes; it does not make hiring decisions. Each candidate is assessed on two
          separate axes, <b>job fit</b> and <b>presentation</b>, which are combined into one score for ranking. Job fit
          dominates; presentation separates candidates of similar fit.
        </p>
        <p>
          The AI model (the one you configured in Settings) does the reading and judging. Everything that can be
          computed exactly, such as splitting documents, measuring layout, scoring and ranking, is done in code, so the
          same judgements always give the same scores.
        </p>
      </section>

      <section class="panel">
        <h2>Pipeline</h2>
        <p class="small muted">${AI} uses the AI model · ${CODE} deterministic, no AI</p>
        <table class="how-table">
          <thead>
            <tr>
              <th>Step</th>
              <th>By</th>
              <th>What happens</th>
            </tr>
          </thead>
          <tbody>
            ${STEPS.map(
              (s) =>
                html`<tr>
                  <td><b>${s.step}</b></td>
                  <td class="nowrap">${kindBadge(s.kind)}</td>
                  <td>${s.what}</td>
                </tr>`,
            )}
          </tbody>
        </table>
      </section>

      <section class="panel">
        <h2>Scoring formulas ${CODE}</h2>
        <p>Each criterion counts as met = 1, partial = 0.5, not met = 0. Nice-to-haves count at half weight.</p>
        <pre>fitScore = 100 × Σ(weight × value) / Σ(weight)</pre>
        <pre>
presentationScore = 0.25·conciseness + 0.20·structure + 0.20·readability
                  + 0.20·impact + 0.10·consistency + 0.05·ats</pre>
        <pre>score = (1 − w) × fitScore + w × presentationScore × 10      w = presentation weight (default 0.15)</pre>
        <p>A triggered dealbreaker disqualifies the candidate.</p>
      </section>

      <section class="panel">
        <h2>Recommendation caps ${CODE}</h2>
        <p>The model proposes Strong yes, Yes, Maybe or No. Code then caps it:</p>
        <ul>
          <li>any critical (weight 3) must-have not met → <b>No</b></li>
          <li>two or more critical must-haves partial → at most <b>Maybe</b></li>
          <li><b>Strong yes</b> requires every must-have met</li>
        </ul>
        <p class="small muted">The candidate page shows the model's original recommendation and explains any cap.</p>
      </section>

      <section class="panel">
        <h2>Score, verdict and symbols</h2>
        <p>The score and the AI verdict answer different questions, so they don't always line up:</p>
        <ul>
          <li><b>Score</b> is a weighted average: how much of the rubric the candidate covers overall.</li>
          <li>
            <b>AI verdict</b> asks whether the key requirements are met. A high score can still be <b>Maybe</b> when two
            critical must-haves are only partial, or <b>No</b> when one is not met.
          </li>
        </ul>
        <p>Symbols in the ranking:</p>
        <ul>
          <li>
            <b>≈</b> close score: the candidate was within the tie margin of others, so their order was set by a
            side-by-side comparison. It says nothing about how strong the candidate is and can appear at any score.
          </li>
          <li><b>⚑</b> high fit score (60 or more) but rated No: worth double-checking.</li>
        </ul>
      </section>

      <section class="panel">
        <h2>Guardrails</h2>
        <ul>
          <li>
            The questionnaire, which contains protected attributes such as gender and nationality, is
            <b>never sent to the model</b>. The model is also told to ignore protected attributes.
          </li>
          <li>
            The resume is the primary source. A claim supported only by the cover letter counts as partial at most.
          </li>
          <li>Every criterion judgement comes with quoted evidence, so you can check it.</li>
          <li>
            Tie-breaks never move a candidate past one outside its group, and candidates are given to the model in an
            arbitrary order so the current ranking doesn't anchor it.
          </li>
          <li>
            AI results are cached by their inputs, so re-opening or re-ranking gives the same answers. Editing the
            rubric re-runs only the criterion judgements and tie-breaks.
          </li>
        </ul>
      </section>

      <section class="panel">
        <h2>Limitations</h2>
        <ul>
          <li>AI judgements can be wrong. Treat scores as a starting point for your own review.</li>
          <li>Visual quality is judged from text positions and font sizes, not from the rendered page.</li>
          <li>Bold, italics and tables are not detected reliably from PDF text.</li>
          <li>OCR of scanned resumes can contain recognition errors.</li>
        </ul>
      </section>
    </main>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById('app')));
