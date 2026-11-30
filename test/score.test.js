import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeScore,
  capRecommendation,
  presentationScore,
  rankCandidates,
  tieGroups,
  PRESENTATION_WEIGHTS,
} from '../src/score.js';

/** @typedef {import('../src/types.js').Rubric} Rubric */
/** @typedef {import('../src/types.js').Evaluation} Evaluation */
/** @typedef {import('../src/types.js').CriterionStatus} CriterionStatus */

/** @type {Rubric} */
const rubric = {
  title: 'Backend Engineer',
  summary: '',
  must_have: [
    { id: 'exp', description: '5+ years backend', weight: 3 },
    { id: 'go', description: 'Go', weight: 3 },
    { id: 'sql', description: 'PostgreSQL', weight: 2 },
  ],
  nice_to_have: [{ id: 'aws', description: 'AWS', weight: 2 }],
  dealbreakers: [{ id: 'visa', description: 'Needs visa sponsorship' }],
};

/**
 * @param {Record<string, CriterionStatus>} statuses
 * @param {Partial<Evaluation>} [extra]
 * @returns {Evaluation}
 */
const evaluation = (statuses, extra = {}) => ({
  criteria: Object.entries(statuses).map(([id, status]) => ({
    id,
    status,
    source: 'resume',
    evidence: '',
    comment: '',
  })),
  dealbreakers: [{ id: 'visa', triggered: false, evidence: '' }],
  strengths: [],
  weaknesses: [],
  fit_summary: '',
  brief: '',
  recommendation: 'strong_yes',
  interview_questions: [],
  ...extra,
});

/** @type {Record<string, CriterionStatus>} */
const allMet = { exp: 'met', go: 'met', sql: 'met', aws: 'met' };

/** @param {number} n */
const dims = (n) => Object.fromEntries(Object.keys(PRESENTATION_WEIGHTS).map((k) => [k, { score: n, comment: '' }]));

describe('computeScore', () => {
  test('all criteria met gives 100', () => {
    const s = computeScore(rubric, evaluation(allMet), null);
    assert.equal(s.fitScore, 100);
    assert.equal(s.score, 100);
    assert.equal(s.presentationScore, null);
    assert.equal(s.mustMet, 3);
    assert.equal(s.niceMet, 1);
    assert.equal(s.disqualified, false);
  });

  test('weights must-haves and counts nice-to-haves at half value', () => {
    // total = 3 + 3 + 2 + 2*0.5 = 9; got = 3*1 + 3*0.5 + 2*0 + 1*1 = 5.5
    const s = computeScore(rubric, evaluation({ exp: 'met', go: 'partial', sql: 'not_met', aws: 'met' }), null);
    assert.equal(s.fitScore, 61.1);
    assert.equal(s.mustPartial, 1);
  });

  test('missing criteria count as not met', () => {
    const s = computeScore(rubric, evaluation({ exp: 'met' }), null);
    // got = 3 of 9
    assert.equal(s.fitScore, 33.3);
    assert.equal(s.mustMet, 1);
  });

  test('blends presentation using the presentation weight', () => {
    const s = computeScore(rubric, evaluation(allMet), /** @type {any} */ (dims(5)));
    assert.equal(s.presentationScore, 5);
    assert.equal(s.score, Math.round(((1 - s.presentationWeight) * 100 + s.presentationWeight * 50) * 10) / 10);
  });

  test('uses the given presentation weight, so a run keeps the one it was created with', () => {
    const s = computeScore(rubric, evaluation(allMet), /** @type {any} */ (dims(5)), 0.4);
    assert.equal(s.presentationWeight, 0.4);
    assert.equal(s.score, 80);
  });

  test('a triggered dealbreaker disqualifies', () => {
    const s = computeScore(
      rubric,
      evaluation(allMet, { dealbreakers: [{ id: 'visa', triggered: true, evidence: 'needs visa' }] }),
      null,
    );
    assert.equal(s.disqualified, true);
    assert.deepEqual(s.triggeredDealbreakers, ['visa']);
  });

  test('ignores triggered dealbreakers that are not in the rubric', () => {
    const s = computeScore(
      rubric,
      evaluation(allMet, { dealbreakers: [{ id: 'made_up', triggered: true, evidence: '' }] }),
      null,
    );
    assert.equal(s.disqualified, false);
  });
});

describe('capRecommendation', () => {
  test('keeps strong_yes when every must-have is met', () => {
    assert.equal(capRecommendation(rubric, evaluation(allMet)), 'strong_yes');
  });

  test('any critical must-have not met caps at no', () => {
    assert.equal(capRecommendation(rubric, evaluation({ ...allMet, go: 'not_met' })), 'no');
  });

  test('two critical must-haves partial caps at maybe', () => {
    assert.equal(capRecommendation(rubric, evaluation({ ...allMet, exp: 'partial', go: 'partial' })), 'maybe');
  });

  test('one non-met must-have caps strong_yes at yes', () => {
    assert.equal(capRecommendation(rubric, evaluation({ ...allMet, sql: 'partial' })), 'yes');
    assert.equal(capRecommendation(rubric, evaluation({ ...allMet, exp: 'partial' })), 'yes');
  });

  test('never raises the model recommendation', () => {
    assert.equal(capRecommendation(rubric, evaluation(allMet, { recommendation: 'maybe' })), 'maybe');
    assert.equal(capRecommendation(rubric, evaluation(allMet, { recommendation: 'no' })), 'no');
  });

  test('treats an unknown recommendation as maybe', () => {
    assert.equal(
      capRecommendation(rubric, evaluation(allMet, { recommendation: /** @type {any} */ ('great') })),
      'maybe',
    );
  });

  test('a missing critical must-have counts as not met', () => {
    assert.equal(capRecommendation(rubric, evaluation({ exp: 'met', sql: 'met' })), 'no');
  });
});

describe('presentationScore', () => {
  test('weights sum to 1', () => {
    const sum = Object.values(PRESENTATION_WEIGHTS).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9);
  });

  test('returns null without a presentation', () => {
    assert.equal(presentationScore(null), null);
  });

  test('computes the weighted average', () => {
    const p = /** @type {any} */ ({ ...dims(0), conciseness: { score: 10 }, impact: { score: 5 } });
    assert.equal(presentationScore(p), 3.5);
  });

  test('clamps out-of-range and missing scores', () => {
    assert.equal(presentationScore(/** @type {any} */ (dims(15))), 10);
    assert.equal(presentationScore(/** @type {any} */ (dims(-3))), 0);
    assert.equal(presentationScore(/** @type {any} */ ({})), 0);
  });
});

describe('rankCandidates', () => {
  /** @param {string} id @param {object} props */
  const c = (id, props) =>
    /** @type {any} */ ({ id, status: 'done', disqualified: false, score: 50, mustMet: 0, ...props });

  test('orders by score then must-haves met; disqualified and failed last', () => {
    const ranked = rankCandidates([
      c('failed', { status: 'error' }),
      c('dq', { disqualified: true, score: 99 }),
      c('low', { score: 40 }),
      c('tieMoreMust', { score: 60, mustMet: 3 }),
      c('tie', { score: 60, mustMet: 2 }),
      c('top', { score: 70 }),
    ]);
    assert.deepEqual(
      ranked.map((x) => x.id),
      ['top', 'tieMoreMust', 'tie', 'low', 'dq', 'failed'],
    );
    assert.deepEqual(
      ranked.map((x) => x.rank),
      [1, 2, 3, 4, 5, null],
    );
  });

  test('orders a tie-break group by its positions, at the group top score, and keeps the score rank', () => {
    /** @param {number} group @param {number} anchor @param {number} position */
    const tb = (group, anchor, position) => ({ group, anchor, position, size: 2, margin: 3, rationale: '' });
    const ranked = rankCandidates([
      c('above', { score: 90 }),
      c('a', { score: 80, tieBreak: tb(0, 80, 2) }),
      c('b', { score: 78, tieBreak: tb(0, 80, 1) }),
      c('ratedNo', { score: 79 }),
      c('below', { score: 70 }),
    ]);
    assert.deepEqual(
      ranked.map((x) => x.id),
      ['above', 'b', 'a', 'ratedNo', 'below'],
    );
    assert.deepEqual(
      ranked.map((x) => x.scoreRank),
      [1, 4, 2, 3, 5],
    );
  });
});

describe('tieGroups', () => {
  /** @param {string} id @param {number} score @param {object} [props] */
  const c = (id, score, props = {}) =>
    /** @type {any} */ ({ id, status: 'done', score, evaluation: { recommendation: 'yes' }, ...props });

  test('groups qualified candidates within the margin of the group top score', () => {
    const groups = tieGroups([c('a', 90), c('b', 88), c('c', 86.5), c('d', 80), c('e', 79), c('f', 60)], 3);
    assert.deepEqual(
      groups.map((g) => g.map((x) => x.id)),
      [
        ['a', 'b'],
        ['d', 'e'],
      ],
    );
  });

  test('leaves out disqualified, failed and "no" candidates', () => {
    const groups = tieGroups(
      [
        c('a', 90),
        c('no', 90, { evaluation: { recommendation: 'no' } }),
        c('dq', 90, { disqualified: true }),
        c('err', 90, { status: 'error' }),
      ],
      3,
    );
    assert.deepEqual(groups, []);
  });

  test('splits groups larger than the maximum size', () => {
    const groups = tieGroups([c('a', 80), c('b', 80), c('c', 80), c('d', 80), c('e', 80)], 3, 2);
    assert.deepEqual(
      groups.map((g) => g.length),
      [2, 2],
    );
  });
});
