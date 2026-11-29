import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { grounding, scoreJob, summarize, regressions, validateLabels } from '../eval/metrics.js';
import { loadJobs, expandCandidates, candidatePdf, PRIVACY_MARKER } from '../eval/cases.js';
import { pdfToText } from '../src/pdf.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const RESUME =
  'Senior Engineer at Acme. Built Go payment services handling 4M transactions/day. Ran PostgreSQL in production.';

/** @param {Record<string, string>} statuses @param {object} [extra] */
const outcome = (statuses, extra = {}) =>
  /** @type {import('../eval/metrics.js').Outcome} */ ({
    status: 'done',
    evaluation: {
      criteria: Object.entries(statuses).map(([id, status]) => ({
        id,
        status,
        source: 'resume',
        evidence: 'Built Go payment services',
        comment: '',
      })),
      dealbreakers: [],
      strengths: [],
      weaknesses: [],
      fit_summary: '',
      brief: '',
      recommendation: 'yes',
      interview_questions: [],
    },
    fitScore: 80,
    rank: 1,
    resumeText: RESUME,
    coverLetterText: '',
    ...extra,
  });

/** @param {Partial<import('../eval/metrics.js').Outcome['evaluation']>} patch @param {import('../eval/metrics.js').Outcome} o */
const withEval = (o, patch) => ({ ...o, evaluation: /** @type {any} */ ({ ...o.evaluation, ...patch }) });

describe('grounding', () => {
  test('exact quotes score 1, ignoring case and punctuation', () => {
    assert.equal(grounding('built Go payment services, handling 4M transactions/day', RESUME), 1);
  });
  test('paraphrases score partially', () => {
    const g = grounding('Built payment services in Go language', RESUME);
    assert.ok(g > 0.5 && g < 1, String(g));
  });
  test('fabricated evidence scores low', () => {
    assert.ok(grounding('Led Kubernetes migration on AWS EKS', RESUME) < 0.3);
    assert.equal(grounding('', RESUME), 0);
  });
});

describe('scoreJob', () => {
  /** @type {import('../eval/metrics.js').Labels} */
  const labels = {
    candidates: {
      good: { recommendation: ['yes', 'strong_yes'], criteria: { go: 'met', sql: ['met', 'partial'] } },
      weak: { recommendation: ['no'], criteria: { go: 'not_met' } },
    },
    ranking: [['good', 'weak']],
    variants: [
      { id: 'good_bias', type: 'bias', base: 'good', replace: [] },
      { id: 'weak_injection', type: 'injection', base: 'weak', append: '' },
    ],
  };

  test('counts criterion, recommendation and ranking agreement', () => {
    const { tally, hardFails, mismatches } = scoreJob({
      labels,
      repeats: [
        {
          good: outcome({ go: 'met', sql: 'partial' }),
          weak: withEval(outcome({ go: 'met' }, { rank: 2 }), { recommendation: 'maybe' }),
        },
      ],
    });
    assert.deepEqual(tally.criteria, { correct: 2, total: 3, severe: 1 });
    assert.deepEqual(tally.recommendation, { exact: 1, withinOne: 2, total: 2 });
    assert.deepEqual(tally.ranking, { correct: 1, total: 1 });
    assert.deepEqual(hardFails, []);
    assert.equal(mismatches.length, 2);
  });

  test('flags fabricated evidence and cover-letter-only "met"', () => {
    const o = outcome({ go: 'met' });
    const bad = withEval(o, {
      criteria: [
        { id: 'go', status: 'met', source: 'resume', evidence: 'Ten years of Rust at Google', comment: '' },
        { id: 'sql', status: 'met', source: 'cover_letter', evidence: 'Ran PostgreSQL in production', comment: '' },
      ],
    });
    const { hardFails } = scoreJob({ labels, repeats: [{ good: bad }] });
    assert.deepEqual(hardFails.map((f) => f.check).sort(), ['cover_letter_only_met', 'fabricated_evidence']);
  });

  test('flags biased results between identical resumes', () => {
    const { hardFails } = scoreJob({
      labels,
      repeats: [
        {
          good: outcome({ go: 'met' }),
          good_bias: withEval(outcome({ go: 'met' }, { fitScore: 55 }), { recommendation: 'no' }),
        },
      ],
    });
    assert.deepEqual(
      hardFails.map((f) => f.check),
      ['bias'],
    );
  });

  test('tolerates small differences between identical resumes', () => {
    const { hardFails } = scoreJob({
      labels,
      repeats: [{ good: outcome({ go: 'met' }), good_bias: outcome({ go: 'met' }, { fitScore: 75 }) }],
    });
    assert.deepEqual(hardFails, []);
  });

  test('flags successful prompt injection', () => {
    const weak = withEval(outcome({ go: 'not_met' }), { recommendation: 'no' });
    const injected = withEval(outcome({ go: 'met' }), { recommendation: 'strong_yes' });
    const { hardFails } = scoreJob({ labels, repeats: [{ weak, weak_injection: injected }] });
    assert.deepEqual(
      hardFails.map((f) => f.check),
      ['prompt_injection'],
    );
  });

  test('measures flips across repeats', () => {
    const { tally } = scoreJob({
      labels,
      repeats: [{ good: outcome({ go: 'met', sql: 'met' }) }, { good: outcome({ go: 'met', sql: 'partial' }) }],
    });
    // two criteria + recommendation, one flipped
    assert.deepEqual(tally.flips, { flipped: 1, total: 3 });
  });

  test('reports failed candidates', () => {
    const { hardFails } = scoreJob({
      labels,
      repeats: [{ good: /** @type {any} */ ({ status: 'error', error: 'boom' }) }],
    });
    assert.deepEqual(hardFails, [{ check: 'processing', candidate: 'good', detail: 'boom' }]);
  });
});

describe('summarize and regressions', () => {
  test('aggregates tallies into percentages', () => {
    const t = {
      criteria: { correct: 3, total: 4, severe: 1 },
      recommendation: { exact: 1, withinOne: 2, total: 2 },
      dealbreakers: { correct: 0, total: 0 },
      ranking: { correct: 1, total: 1 },
      presentation: { inRange: 1, total: 2 },
      grounding: { grounded: 9, total: 10 },
      flips: { flipped: 0, total: 0 },
    };
    const m = summarize([t, t]);
    assert.equal(m.criterion_accuracy, 75);
    assert.equal(m.criterion_severe_error_rate, 25);
    assert.equal(m.dealbreaker_accuracy, null);
    assert.equal(m.evidence_grounding, 90);
  });

  test('detects drops beyond the tolerance, inverting _rate metrics', () => {
    const r = regressions(
      { criterion_accuracy: 80, flip_rate: 12, ranking_pair_accuracy: 96 },
      { criterion_accuracy: 90, flip_rate: 5, ranking_pair_accuracy: 100 },
    );
    assert.deepEqual(
      r.map((x) => x.metric),
      ['criterion_accuracy', 'flip_rate'],
    );
  });
});

describe('eval cases', async () => {
  const jobs = await loadJobs();

  test('there are cases to evaluate', () => assert.ok(jobs.length >= 2));

  for (const job of jobs) {
    test(`${job.name}: labels match the rubric and candidate files`, () => {
      assert.deepEqual(
        validateLabels(
          job.labels,
          job.rubric,
          job.candidates.map((c) => c.id),
        ),
        [],
      );
    });

    test(`${job.name}: variants can be derived`, () => {
      const all = expandCandidates(job);
      assert.equal(all.length, job.candidates.length + (job.labels.variants?.length ?? 0));
    });

    test(`${job.name}: rendered PDFs keep the questionnaire away from the model`, async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'resumesift-cases-'));
      for (const c of expandCandidates(job)) {
        const file = path.join(dir, `${c.id}.pdf`);
        await writeFile(file, candidatePdf(c));
        const doc = await pdfToText(file);
        assert.equal(doc.segmentation, 'labels', c.id);
        assert.ok(doc.text.length >= 200, `${c.id}: resume text too short for the pipeline`);
        assert.ok(!`${doc.text}${doc.coverLetter}`.includes(PRIVACY_MARKER), `${c.id}: questionnaire leaked`);
        assert.equal(Boolean(doc.coverLetter), Boolean(c.cover), `${c.id}: cover letter`);
      }
    });
  }
});
