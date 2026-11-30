/** @typedef {import('./types.js').Rubric} Rubric */
/** @typedef {import('./types.js').Evaluation} Evaluation */
/** @typedef {import('./types.js').Presentation} Presentation */
/** @typedef {import('./types.js').Candidate} Candidate */
/** @typedef {import('./types.js').CriterionStatus} CriterionStatus */
/** @typedef {import('./types.js').Recommendation} Recommendation */

/** @type {Record<CriterionStatus, number>} */
const VALUE = { met: 1, partial: 0.5, not_met: 0 };
const NICE_TO_HAVE_FACTOR = 0.5;
export const DEFAULT_PRESENTATION_WEIGHT = 0.15;
export const PRESENTATION_WEIGHTS = {
  conciseness: 0.25,
  structure: 0.2,
  readability: 0.2,
  impact: 0.2,
  consistency: 0.1,
  ats: 0.05,
};

// Weighted presentation score (0-10) from the per-dimension judgements.
/** @param {Presentation | null | undefined} p */
export function presentationScore(p) {
  if (!p) {
    return null;
  }
  let s = 0;
  for (const [k, w] of Object.entries(PRESENTATION_WEIGHTS)) {
    s += w * Math.min(10, Math.max(0, Number(p[/** @type {keyof typeof PRESENTATION_WEIGHTS} */ (k)]?.score) || 0));
  }
  return Math.round(s * 10) / 10;
}

/** @type {Recommendation[]} */
const REC_ORDER = ['no', 'maybe', 'yes', 'strong_yes'];

// Caps the model's recommendation by the critical (weight 3) must-have outcomes:
// any not met -> no; 2+ partial -> at most maybe; strong_yes needs every must-have met.
/** @param {Rubric} rubric @param {Evaluation} evaluation @returns {Recommendation} */
export function capRecommendation(rubric, evaluation) {
  const byId = new Map(evaluation.criteria.map((c) => [c.id, c.status]));
  const statuses = rubric.must_have.map((c) => ({ weight: c.weight ?? 1, s: byId.get(c.id) ?? 'not_met' }));
  const critical = statuses.filter((c) => c.weight >= 3);
  /** @type {Recommendation} */
  let cap = 'strong_yes';
  if (statuses.some((c) => c.s !== 'met')) {
    cap = 'yes';
  }
  if (critical.filter((c) => c.s === 'partial').length >= 2) {
    cap = 'maybe';
  }
  if (critical.some((c) => c.s === 'not_met')) {
    cap = 'no';
  }
  const rec = REC_ORDER.includes(evaluation.recommendation) ? evaluation.recommendation : 'maybe';
  return REC_ORDER[Math.min(REC_ORDER.indexOf(rec), REC_ORDER.indexOf(cap))];
}

// Deterministic score (0-100): job fit from per-criterion judgements, blended with presentation.
/**
 * @param {Rubric} rubric
 * @param {Evaluation} evaluation
 * @param {Presentation | null | undefined} presentation
 * @param {number} [presentationWeight] Share of the score from presentation (0-1), fixed per run.
 */
export function computeScore(rubric, evaluation, presentation, presentationWeight = DEFAULT_PRESENTATION_WEIGHT) {
  const byId = new Map(evaluation.criteria.map((c) => [c.id, c]));
  let total = 0;
  let got = 0;
  let mustMet = 0;
  let mustPartial = 0;
  for (const c of rubric.must_have) {
    const s = byId.get(c.id)?.status ?? 'not_met';
    const w = c.weight ?? 1;
    total += w;
    got += w * VALUE[s];
    if (s === 'met') {
      mustMet++;
    }
    if (s === 'partial') {
      mustPartial++;
    }
  }
  let niceMet = 0;
  for (const c of rubric.nice_to_have) {
    const s = byId.get(c.id)?.status ?? 'not_met';
    const w = (c.weight ?? 1) * NICE_TO_HAVE_FACTOR;
    total += w;
    got += w * VALUE[s];
    if (s === 'met') {
      niceMet++;
    }
  }
  const dealbreakerIds = new Set(rubric.dealbreakers.map((d) => d.id));
  const triggered = (evaluation.dealbreakers || []).filter((d) => d.triggered && dealbreakerIds.has(d.id));
  const fitScore = total ? Math.round((got / total) * 1000) / 10 : 0;
  const pScore = presentationScore(presentation);
  const score =
    pScore == null
      ? fitScore
      : Math.round(((1 - presentationWeight) * fitScore + presentationWeight * pScore * 10) * 10) / 10;
  return {
    score,
    fitScore,
    presentationScore: pScore,
    presentationWeight,
    mustMet,
    mustPartial,
    mustTotal: rubric.must_have.length,
    niceMet,
    niceTotal: rubric.nice_to_have.length,
    disqualified: triggered.length > 0,
    triggeredDealbreakers: triggered.map((d) => d.id),
  };
}

export const DEFAULT_TIE_MARGIN = 3;
export const MAX_TIE_GROUP = 8;

/**
 * Groups qualified candidates not rated "no" whose scores are within `margin` points of the group's top score.
 * Only groups of two or more are returned, largest score first, each at most `maxSize` long.
 * @param {Candidate[]} candidates
 * @param {number} margin
 * @param {number} [maxSize]
 * @returns {Candidate[][]}
 */
export function tieGroups(candidates, margin, maxSize = MAX_TIE_GROUP) {
  const eligible = candidates
    .filter((c) => c.status === 'done' && !c.disqualified && c.evaluation?.recommendation !== 'no')
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  /** @type {Candidate[][]} */
  const groups = [];
  /** @type {Candidate[]} */
  let group = [];
  for (const c of eligible) {
    if (group.length && ((group[0].score ?? 0) - (c.score ?? 0) > margin || group.length >= maxSize)) {
      groups.push(group);
      group = [];
    }
    group.push(c);
  }
  groups.push(group);
  return groups.filter((g) => g.length >= 2);
}

/** @param {Candidate} a @param {Candidate} b */
const byScore = (a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.mustMet ?? 0) - (a.mustMet ?? 0);
/** @param {Candidate} c */
const sortScore = (c) => c.tieBreak?.anchor ?? c.score ?? 0;

/**
 * Sorts done candidates and assigns ranks; failures go last. Qualified candidates come first, ordered by score.
 * Candidates in a tie-break group share their group's top score and are ordered by the tie-break.
 * `scoreRank` is the rank by score alone, for explaining how far a tie-break moved a candidate.
 * @param {Candidate[]} candidates
 */
export function rankCandidates(candidates) {
  const ok = candidates.filter((c) => c.status === 'done');
  /** @param {Candidate} a @param {Candidate} b */
  const qualifiedFirst = (a, b) => (a.disqualified === b.disqualified ? 0 : a.disqualified ? 1 : -1);
  [...ok].sort((a, b) => qualifiedFirst(a, b) || byScore(a, b)).forEach((c, i) => (c.scoreRank = i + 1));
  ok.sort((a, b) => {
    const q = qualifiedFirst(a, b);
    if (q) {
      return q;
    }
    const s = sortScore(b) - sortScore(a);
    if (s) {
      return s;
    }
    const ga = a.tieBreak?.group ?? Infinity;
    const gb = b.tieBreak?.group ?? Infinity;
    if (ga !== gb) {
      return ga - gb;
    }
    if (a.tieBreak && b.tieBreak) {
      return a.tieBreak.position - b.tieBreak.position;
    }
    return byScore(a, b);
  });
  ok.forEach((c, i) => (c.rank = i + 1));
  const rest = candidates.filter((c) => c.status !== 'done');
  rest.forEach((c) => (c.rank = null));
  return [...ok, ...rest];
}
