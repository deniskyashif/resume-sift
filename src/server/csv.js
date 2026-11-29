/** @typedef {import('../types.js').Candidate} Candidate */
/** @typedef {import('../types.js').Reviews} Reviews */

/** @param {unknown} v */
const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

const HEADER = [
  'rank',
  'name',
  'review_decision',
  'review_notes',
  'brief',
  'score',
  'fit_score',
  'presentation_score',
  'recommendation',
  'must_have_met',
  'nice_to_have_met',
  'disqualified',
  'years_experience',
  'current_role',
  'current_company',
  'location',
  'email',
  'phone',
  'fit_summary',
  'strengths',
  'weaknesses',
  'presentation_summary',
  'presentation_issues',
  'resume_pages',
  'file',
];

/**
 * @param {Candidate} c
 * @param {Reviews} reviews
 */
function row(c, reviews) {
  const p = c.profile;
  const e = c.evaluation;
  const review = reviews[c.id];
  return [
    c.rank,
    p?.name,
    review?.decision,
    review?.notes,
    e?.brief,
    c.score,
    c.fitScore,
    c.presentationScore,
    e?.recommendation,
    c.mustTotal != null ? `${c.mustMet}/${c.mustTotal}` : '',
    c.niceTotal != null ? `${c.niceMet}/${c.niceTotal}` : '',
    c.disqualified ? 'yes' : '',
    p?.total_years_experience,
    p?.current_role,
    p?.current_company,
    p?.location,
    p?.email,
    p?.phone,
    e?.fit_summary ?? c.error,
    (e?.strengths || []).join(' | '),
    (e?.weaknesses || []).join(' | '),
    c.presentation?.summary,
    (c.presentation?.issues || []).map((i) => `[${i.severity}] ${i.issue}`).join(' | '),
    (c.resumePages || []).join(' '),
    c.file,
  ];
}

/**
 * @param {Candidate[]} candidates
 * @param {Reviews} reviews
 */
export function toCsv(candidates, reviews) {
  return [HEADER, ...candidates.map((c) => row(c, reviews))].map((r) => r.map(cell).join(',')).join('\n');
}
