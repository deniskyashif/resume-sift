import { completeJSON } from './azure.js';
import { rubricSchema, profileSchema, evaluationSchema, presentationSchema, rerankSchema } from './schemas.js';

/** @typedef {import('./types.js').Rubric} Rubric */
/** @typedef {import('./types.js').Profile} Profile */
/** @typedef {import('./types.js').Evaluation} Evaluation */
/** @typedef {import('./types.js').Presentation} Presentation */
/** @typedef {import('./types.js').DoneCandidate} DoneCandidate */

const MAX_RESUME_CHARS = 30000;
const MAX_COVER_CHARS = 8000;

/** @param {string} jobPrompt @returns {Promise<Rubric>} */
export async function buildRubric(jobPrompt) {
  const rubric = await completeJSON({
    schemaName: 'rubric',
    schema: rubricSchema,
    system: `You are an expert technical recruiter. Convert a job description / hiring requirements into a precise, objective evaluation rubric.
- must_have: essential requirements (weight 3 = critical, 2 = important, 1 = minor). Typically 4-8 items.
- nice_to_have: preferred qualifications. Typically 2-6 items.
- dealbreakers: only hard disqualifiers explicitly implied by the requirements (e.g. required work authorization/location). Often empty.
- The input may contain the hiring manager's own guidelines alongside a formal job description. The guidelines take precedence: mirror their emphasis in the weights (e.g. "required" -> must_have weight 3; "big plus" or a stated preference -> nice_to_have weight 3; "good to have, not critical" -> weight 1), and put their rules on what counts as relevant experience or seniority into the experience criterion's description.
- Each criterion must be specific and verifiable from a resume. Use short snake_case ids, unique across all lists.
- title: short position title. summary: one-sentence summary of the role.`,
    user: jobPrompt,
  });
  return rubric;
}

/** @param {string} resumeText @returns {Promise<Profile>} */
export async function extractProfile(resumeText) {
  return completeJSON({
    schemaName: 'profile',
    schema: profileSchema,
    system: `Extract a structured candidate profile from resume text. Use only information present in the resume; use "" or [] when unknown.
- total_years_experience: estimate of professional experience in years (number, 0 if unknown).
- experience: most recent first; dates as written (e.g. "Jan 2020", "Present"); 2-4 concise highlights each.
- skills: normalized, deduplicated technical and domain skills.
- headline: one-line professional headline.`,
    user: resumeText.slice(0, MAX_RESUME_CHARS),
  });
}

/**
 * @param {{ rubric: Rubric, profile: Profile, resumeText: string, coverLetterText: string, guidelines: string }} input
 * @returns {Promise<Evaluation>}
 */
export async function evaluateCandidate({ rubric, profile, resumeText, coverLetterText, guidelines }) {
  const criteria = [
    ...rubric.must_have.map((c) => ({ ...c, type: 'must_have' })),
    ...rubric.nice_to_have.map((c) => ({ ...c, type: 'nice_to_have' })),
  ];
  return completeJSON({
    schemaName: 'evaluation',
    schema: evaluationSchema,
    system: `You are a rigorous, fair hiring evaluator. Assess a candidate against a rubric using ONLY evidence from the resume and cover letter.
Rules:
- Return exactly one entry in "criteria" for every rubric criterion id, in the same order.
- status: "met" = clear evidence; "partial" = some/indirect evidence or slightly below the bar; "not_met" = no evidence or clearly below.
- The resume is the primary source. The cover letter may add context, but a claim supported ONLY by the cover letter (no concrete backing in the resume) can be at most "partial".
- source: where the evidence comes from ("resume", "cover_letter", "both", or "none").
- evidence: a short verbatim quote or close paraphrase supporting the judgement ("" if none).
- comment: one short sentence explaining the judgement.
- Return one entry in "dealbreakers" for every dealbreaker id; triggered=true only with clear evidence.
- strengths / weaknesses: 3-6 specific bullet points each, relative to THIS role's requirements.
- fit_summary: 2-3 sentences.
- brief: a one-line, spreadsheet-cell note of the key facts, as terse fragments separated by "; " (NOT full sentences), about 15-25 words. Cover: seniority/years, core stack or domain, notable employer or achievement, the biggest gap vs this role, and location if relevant. Example: "8y backend; Go/K8s/Postgres; ex-Stripe payments; led team of 5; no AWS; Sofia".
- interview_questions: 4-6 questions that are both relevant to THIS role and anchored in specific claims from the resume/cover letter, so the interviewer can verify the candidate actually has the experience or understanding they claim. Guidelines:
  - Prioritise claims that matter most for the role's must-haves (skills, technologies, achievements, metrics, leadership, domain expertise).
  - Reference the claim concretely (e.g. "You mention migrating X to Kubernetes at Acme; ...") and ask for depth only real experience would give: design decisions and trade-offs, how it worked under the hood, what went wrong and how they fixed it, their personal contribution vs the team's, how a stated metric was measured.
  - Favour probing, open-ended "walk me through / why / what would you do if" questions over yes/no or trivia; where useful, extend into a role-relevant scenario that tests the claimed knowledge.
  - Include at most one question on a significant gap vs the role's requirements; the rest should verify claims.
  - Be especially sceptical of vague buzzword-style claims ("expert in", "deep understanding of") and claims backed only by the cover letter.
- hiring_guidelines (if provided) are the hiring manager's own instructions and job description. Follow them; they override generic leniency.
- Relevant experience: count only years in roles whose actual function is the target role (judge by title AND duties). Do not count internships, assistantships, academic/research or student roles, or roles in adjacent functions (e.g. data analysis, economics, research, finance, operations support) just because they touched a product, a dashboard or Agile practices. Delivering a website/dashboard as an analyst is not product ownership. When the relevant years are below the bar, the experience criterion is "not_met", not "partial".
- recommendation (be critical; only a small share of applicants should be "yes" or better):
  - "strong_yes": clearly a top candidate; meets all must-haves with strong, direct evidence of doing this job.
  - "yes": worth interviewing; currently or recently in the target role with enough relevant years, at most minor gaps.
  - "maybe": adjacent background or notable gaps in must-haves; interview only if the pool is thin.
  - "no": career is mainly in a different function, too junior, or misses critical must-haves.
- Judge job fit only; resume formatting is assessed separately.
- Ignore name, gender, age, nationality, photos and other protected attributes.`,
    user: JSON.stringify({
      role: { title: rubric.title, summary: rubric.summary },
      hiring_guidelines: guidelines || '',
      criteria: criteria.map(({ id, description, type }) => ({ id, description, type })),
      dealbreakers: rubric.dealbreakers,
      candidate_profile: profile,
      resume_text: resumeText.slice(0, MAX_RESUME_CHARS),
      cover_letter_text: (coverLetterText || '').slice(0, MAX_COVER_CHARS) || '(no cover letter provided)',
    }),
  });
}

/**
 * @param {{ resumeText: string, layout: object | null, years: number, coverLetterText: string }} input
 * @returns {Promise<Presentation>}
 */
export async function assessPresentation({ resumeText, layout, years, coverLetterText }) {
  return completeJSON({
    schemaName: 'presentation',
    schema: presentationSchema,
    system: `You are an experienced hiring manager judging HOW a resume is written and laid out, not whether the candidate fits a job.
Readers skim a resume in under a minute: reward resumes that are short, well structured, specific and free of fluff.

Inputs: the resume text (line breaks preserved; text extracted from PDF, so hyperlinks may appear only as their label, e.g. "LinkedIn"), objective layout measurements, and the candidate's approximate years of experience.

Score each dimension 0-10 (10 = exemplary, 7 = good, 5 = average, 3 = poor, 0 = unusable) with one short comment:
- conciseness: to the point, no fluff. Penalize buzzword-heavy or generic summaries/objectives ("results-driven team player"), repetition of the same achievement, filler words, listing every tool ever touched, irrelevant/outdated detail, and excessive length. Length expectation by experience: <5 years -> 1 page; 5-10 years -> up to 2 pages; 10+ years -> 2 pages ideal, 3 acceptable only if dense with relevant detail. Anything longer is too long. Prefer shorter resumes with well described details: fluff and repetition are penalized more than length itself.
- structure: clear standard sections (contact, summary, experience, education, skills) in a logical order; reverse-chronological experience; each role shows title, organization, dates; important information first.
- readability: easy to skim; bullets rather than long paragraphs; bullets ideally 1-2 lines; sensible text density and white space; clear visual hierarchy of headings.
- impact: bullets describe concrete achievements with outcomes, scope and numbers (what changed, by how much) rather than lists of duties/responsibilities.
- consistency: consistent date formats, tense (past for previous roles), punctuation, capitalization and formatting; no typos or grammatical errors.
- ats: parseable by applicant tracking systems: real text, standard headings, no critical content in images or complex multi-column/table layouts, contact details in the body.

Use the layout measurements as facts (e.g. pages, words_per_page, avg_bullet_words, bullets_over_two_lines, dense_paragraphs, date_styles, multi_column_pages, images) and combine them with your reading of the text.
- length_verdict / length_comment: judge page count and word count against the experience-based expectation above.
- issues: 3-8 most important problems, most severe first; each with the affected dimension and a short verbatim example from the resume ("" if not applicable).
- positives: 1-4 things done well.
- summary: one or two sentences on overall presentation quality.
- cover_letter_note: one sentence on the cover letter's clarity and focus, or "" if none was provided. It does not affect the scores.
Be calibrated and strict: most resumes should land between 4 and 8. Ignore name, gender, age, nationality, photos and other protected attributes.`,
    user: JSON.stringify({
      years_experience: years,
      layout,
      resume_text: resumeText.slice(0, MAX_RESUME_CHARS),
      cover_letter_text: (coverLetterText || '').slice(0, MAX_COVER_CHARS),
    }),
  });
}

/**
 * @param {{ rubric: Rubric, candidates: DoneCandidate[] }} input
 * @returns {Promise<{ ranking: { id: string, rationale: string }[] }>}
 */
export async function rerankTop({ rubric, candidates }) {
  return completeJSON({
    schemaName: 'rerank',
    schema: rerankSchema,
    system: `You are a hiring committee chair. Compare the shortlisted candidates side by side against the role rubric and produce a final ranking from best to worst fit.
Job fit is the primary factor. Resume presentation quality (presentation_score, 0-10) is secondary: use it mainly to separate candidates of similar fit.
Include every candidate id exactly once. rationale: one sentence on why this candidate is placed here relative to neighbours.`,
    user: JSON.stringify({
      rubric,
      candidates: candidates.map((c) => ({
        id: c.id,
        score: c.score,
        fit_score: c.fitScore,
        presentation_score: c.presentationScore,
        presentation_summary: c.presentation?.summary,
        headline: c.profile.headline,
        years: c.profile.total_years_experience,
        fit_summary: c.evaluation.fit_summary,
        strengths: c.evaluation.strengths,
        weaknesses: c.evaluation.weaknesses,
        criteria: c.evaluation.criteria.map(({ id, status }) => ({ id, status })),
      })),
    }),
  });
}
