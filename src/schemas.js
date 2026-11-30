// JSON schemas for Azure OpenAI structured outputs (strict mode:
// every property required, additionalProperties false).

const str = { type: 'string' };
const num = { type: 'number' };
const strArr = { type: 'array', items: str };
/** @param {Record<string, object>} properties */
const obj = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const criterion = obj({
  id: str,
  description: str,
  weight: { type: 'integer', enum: [1, 2, 3] },
});

export const rubricSchema = obj({
  title: str,
  summary: str,
  must_have: { type: 'array', items: criterion },
  nice_to_have: { type: 'array', items: criterion },
  dealbreakers: { type: 'array', items: obj({ id: str, description: str }) },
});

export const profileSchema = obj({
  name: str,
  email: str,
  phone: str,
  location: str,
  headline: str,
  current_role: str,
  current_company: str,
  total_years_experience: num,
  summary: str,
  skills: strArr,
  languages: strArr,
  experience: {
    type: 'array',
    items: obj({ title: str, company: str, start: str, end: str, highlights: strArr }),
  },
  education: {
    type: 'array',
    items: obj({ degree: str, institution: str, year: str }),
  },
  certifications: strArr,
  links: strArr,
});

export const evaluationSchema = obj({
  criteria: {
    type: 'array',
    items: obj({
      id: str,
      status: { type: 'string', enum: ['met', 'partial', 'not_met'] },
      source: { type: 'string', enum: ['resume', 'cover_letter', 'both', 'none'] },
      evidence: str,
      comment: str,
    }),
  },
  dealbreakers: {
    type: 'array',
    items: obj({ id: str, triggered: { type: 'boolean' }, evidence: str }),
  },
  strengths: strArr,
  weaknesses: strArr,
  fit_summary: str,
  brief: str,
  recommendation: { type: 'string', enum: ['strong_yes', 'yes', 'maybe', 'no'] },
  interview_questions: strArr,
});

export const PRESENTATION_DIMENSIONS = ['conciseness', 'structure', 'readability', 'impact', 'consistency', 'ats'];

const dimension = obj({ score: num, comment: str });

export const presentationSchema = obj({
  ...Object.fromEntries(PRESENTATION_DIMENSIONS.map((d) => [d, dimension])),
  length_verdict: { type: 'string', enum: ['too_short', 'appropriate', 'slightly_long', 'too_long'] },
  length_comment: str,
  issues: {
    type: 'array',
    items: obj({
      severity: { type: 'string', enum: ['high', 'medium', 'low'] },
      dimension: { type: 'string', enum: PRESENTATION_DIMENSIONS },
      issue: str,
      example: str,
    }),
  },
  positives: strArr,
  summary: str,
  cover_letter_note: str,
});

export const rerankSchema = obj({
  ranking: {
    type: 'array',
    items: obj({ id: str, rationale: str }),
  },
});

export const ocrSchema = obj({ text: str });
