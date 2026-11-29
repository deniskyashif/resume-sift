const VALUE = { met: 1, partial: 0.5, not_met: 0 };
const NICE_TO_HAVE_FACTOR = 0.5;
export const PRESENTATION_WEIGHT = Math.min(1, Math.max(0, Number(process.env.PRESENTATION_WEIGHT ?? 0.15)));
export const PRESENTATION_WEIGHTS = { conciseness: 0.25, structure: 0.2, readability: 0.2, impact: 0.2, consistency: 0.1, ats: 0.05 };

// Weighted presentation score (0-10) from the per-dimension judgements.
export function presentationScore(p) {
  if (!p) return null;
  let s = 0;
  for (const [k, w] of Object.entries(PRESENTATION_WEIGHTS)) s += w * Math.min(10, Math.max(0, Number(p[k]?.score) || 0));
  return Math.round(s * 10) / 10;
}

const REC_ORDER = ['no', 'maybe', 'yes', 'strong_yes'];

// Caps the model's recommendation by the critical (weight 3) must-have outcomes:
// any not met -> no; 2+ partial -> at most maybe; strong_yes needs every must-have met.
export function capRecommendation(rubric, evaluation) {
  const byId = new Map(evaluation.criteria.map((c) => [c.id, c.status]));
  const statuses = rubric.must_have.map((c) => ({ weight: c.weight, s: byId.get(c.id) ?? 'not_met' }));
  const critical = statuses.filter((c) => c.weight >= 3);
  let cap = 'strong_yes';
  if (statuses.some((c) => c.s !== 'met')) cap = 'yes';
  if (critical.filter((c) => c.s === 'partial').length >= 2) cap = 'maybe';
  if (critical.some((c) => c.s === 'not_met')) cap = 'no';
  const rec = REC_ORDER.includes(evaluation.recommendation) ? evaluation.recommendation : 'maybe';
  return REC_ORDER[Math.min(REC_ORDER.indexOf(rec), REC_ORDER.indexOf(cap))];
}

// Deterministic score (0-100): job fit from per-criterion judgements, blended with presentation.
export function computeScore(rubric, evaluation, presentation) {
  const byId = new Map(evaluation.criteria.map((c) => [c.id, c]));
  let total = 0;
  let got = 0;
  let mustMet = 0;
  let mustPartial = 0;
  for (const c of rubric.must_have) {
    const s = byId.get(c.id)?.status ?? 'not_met';
    total += c.weight;
    got += c.weight * VALUE[s];
    if (s === 'met') mustMet++;
    if (s === 'partial') mustPartial++;
  }
  let niceMet = 0;
  for (const c of rubric.nice_to_have) {
    const s = byId.get(c.id)?.status ?? 'not_met';
    const w = c.weight * NICE_TO_HAVE_FACTOR;
    total += w;
    got += w * VALUE[s];
    if (s === 'met') niceMet++;
  }
  const dealbreakerIds = new Set(rubric.dealbreakers.map((d) => d.id));
  const triggered = (evaluation.dealbreakers || []).filter((d) => d.triggered && dealbreakerIds.has(d.id));
  const fitScore = total ? Math.round((got / total) * 1000) / 10 : 0;
  const pScore = presentationScore(presentation);
  const score = pScore == null ? fitScore : Math.round(((1 - PRESENTATION_WEIGHT) * fitScore + PRESENTATION_WEIGHT * pScore * 10) * 10) / 10;
  return {
    score,
    fitScore,
    presentationScore: pScore,
    presentationWeight: PRESENTATION_WEIGHT,
    mustMet,
    mustPartial,
    mustTotal: rubric.must_have.length,
    niceMet,
    niceTotal: rubric.nice_to_have.length,
    disqualified: triggered.length > 0,
    triggeredDealbreakers: triggered.map((d) => d.id),
  };
}

export function rankCandidates(candidates) {
  const ok = candidates.filter((c) => c.status === 'done');
  ok.sort((a, b) => {
    if (a.disqualified !== b.disqualified) return a.disqualified ? 1 : -1;
    if ((a.llmRank ?? Infinity) !== (b.llmRank ?? Infinity)) return (a.llmRank ?? Infinity) - (b.llmRank ?? Infinity);
    return b.score - a.score || b.mustMet - a.mustMet;
  });
  ok.forEach((c, i) => (c.rank = i + 1));
  const rest = candidates.filter((c) => c.status !== 'done');
  rest.forEach((c) => (c.rank = null));
  return [...ok, ...rest];
}
