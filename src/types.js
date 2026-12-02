// Shared JSDoc types for the server and the browser UI. Type-only: nothing is exported at runtime.

/**
 * @typedef {'strong_yes' | 'yes' | 'maybe' | 'no'} Recommendation
 * @typedef {'met' | 'partial' | 'not_met'} CriterionStatus
 * @typedef {'yes' | 'maybe' | 'no'} ReviewDecision
 * @typedef {'running' | 'review' | 'stopped' | 'cancelled' | 'done' | 'error'} RunStatus
 * @typedef {'rubric' | 'review' | 'analyze' | 'rerank' | 'done' | 'error' | 'stopped' | 'cancelled'} Stage
 * @typedef {'conciseness' | 'structure' | 'readability' | 'impact' | 'consistency' | 'ats'} PresentationDimension
 */

/**
 * @typedef {object} Criterion
 * @property {string} id
 * @property {string} description
 * @property {1 | 2 | 3} [weight] Absent for dealbreakers.
 */

/**
 * @typedef {object} Rubric
 * @property {string} title
 * @property {string} summary
 * @property {Criterion[]} must_have
 * @property {Criterion[]} nice_to_have
 * @property {Criterion[]} dealbreakers
 */

/**
 * @typedef {object} Profile
 * @property {string} name
 * @property {string} email
 * @property {string} phone
 * @property {string} location
 * @property {string} headline
 * @property {string} current_role
 * @property {string} current_company
 * @property {number} total_years_experience
 * @property {string} summary
 * @property {string[]} skills
 * @property {string[]} languages
 * @property {{ title: string, company: string, start: string, end: string, highlights: string[] }[]} experience
 * @property {{ degree: string, institution: string, year: string }[]} education
 * @property {string[]} certifications
 * @property {string[]} links
 */

/**
 * @typedef {object} CriterionEvaluation
 * @property {string} id
 * @property {CriterionStatus} status
 * @property {'resume' | 'cover_letter' | 'both' | 'none'} [source]
 * @property {string} evidence
 * @property {string} comment
 */

/**
 * @typedef {object} Evaluation
 * @property {CriterionEvaluation[]} criteria
 * @property {{ id: string, triggered: boolean, evidence: string }[]} dealbreakers
 * @property {string[]} strengths
 * @property {string[]} weaknesses
 * @property {string} fit_summary
 * @property {string} brief
 * @property {Recommendation} recommendation
 * @property {Recommendation} [llm_recommendation]
 * @property {string[]} interview_questions
 */

/**
 * @typedef {object} Presentation
 * @property {{ score: number, comment: string }} conciseness
 * @property {{ score: number, comment: string }} structure
 * @property {{ score: number, comment: string }} readability
 * @property {{ score: number, comment: string }} impact
 * @property {{ score: number, comment: string }} consistency
 * @property {{ score: number, comment: string }} ats
 * @property {'too_short' | 'appropriate' | 'slightly_long' | 'too_long'} length_verdict
 * @property {string} length_comment
 * @property {{ severity: 'high' | 'medium' | 'low', dimension: PresentationDimension, issue: string, example: string }[]} issues
 * @property {string[]} positives
 * @property {string} summary
 * @property {string} cover_letter_note
 */

/**
 * @typedef {object} Layout
 * @property {number} pages
 * @property {number} words
 * @property {number} bullets
 * @property {number} avg_bullet_words
 * @property {number} bullets_over_two_lines
 * @property {number} dense_paragraphs
 * @property {number} multi_column_pages
 * @property {string[]} date_styles
 */

/**
 * @typedef {object} TieBreak
 * @property {number} group Index of the group, highest scores first.
 * @property {number} anchor Top score in the group; every member is ranked as if it had this score.
 * @property {number} position 1-based position within the group after the tie-break.
 * @property {number} size
 * @property {number} margin Points that defined "close" for this run.
 * @property {string} rationale
 */

/**
 * @typedef {object} Usage
 * @property {number} calls
 * @property {number} inputTokens
 * @property {number} outputTokens
 */

/**
 * Response of POST /api/runs/:id/estimate. Token counts are approximate.
 * @typedef {object} Estimate
 * @property {number} files Resumes to process.
 * @property {number} cached Of those, resumes whose model results are already cached.
 * @property {number} ocrPages Scanned pages that need OCR.
 * @property {number} calls
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number | null} cost Null when no prices are set.
 */

/**
 * A resume in a run. Failed files only carry the base fields plus `error`.
 * @typedef {object} Candidate
 * @property {string} id
 * @property {string} file
 * @property {string} path
 * @property {'done' | 'error'} status
 * @property {string} [error]
 * @property {number} [attempts]
 * @property {number | null} [rank]
 * @property {number} [scoreRank] Rank by score alone, before tie-breaks.
 * @property {TieBreak} [tieBreak] Set when the candidate was in a group of near-equal scores ordered by the model.
 * @property {number} [llmRank] Legacy: shortlist order from runs created before tie-breaks.
 * @property {string} [rerankRationale] Legacy, see llmRank.
 * @property {string} [rubricKey]
 * @property {number[]} [ocrPages] Pages whose text was read from scanned images.
 * @property {number} [pages]
 * @property {number[]} [resumePages]
 * @property {number[]} [coverLetterPages]
 * @property {'resume_in_cover_letter' | 'fallback' | string} [segmentation]
 * @property {boolean} [coverLetterIsResume]
 * @property {Layout | null} [layout]
 * @property {Profile} [profile]
 * @property {Evaluation} [evaluation]
 * @property {Presentation} [presentation]
 * @property {number} [score]
 * @property {number} [fitScore]
 * @property {number | null} [presentationScore]
 * @property {number} [presentationWeight]
 * @property {number} [mustMet]
 * @property {number} [mustPartial]
 * @property {number} [mustTotal]
 * @property {number} [niceMet]
 * @property {number} [niceTotal]
 * @property {boolean} [disqualified]
 * @property {string[]} [triggeredDealbreakers]
 */

/**
 * A candidate that was analyzed successfully: all scoring fields are present.
 * @typedef {Candidate & Required<Pick<Candidate, 'profile' | 'evaluation' | 'score' | 'fitScore' | 'mustMet' | 'mustPartial' | 'mustTotal' | 'niceMet' | 'niceTotal'>>} DoneCandidate
 */

/**
 * @typedef {object} Results
 * @property {Candidate[]} candidates
 * @property {boolean} [partial]
 */

/**
 * @typedef {object} RunMeta
 * @property {string} id
 * @property {string} name
 * @property {string} title
 * @property {string} jobPrompt
 * @property {string} folder
 * @property {string} model
 * @property {'azure' | 'openai'} [provider] Missing on runs created before other providers were supported (Azure).
 * @property {number} presentationWeight
 * @property {number} [rerankTop] Legacy: shortlist size of runs created before tie-breaks.
 * @property {number} [tieMargin] Missing on runs created before it was recorded.
 * @property {Usage} [usage] Model calls and tokens used so far.
 * @property {string} createdAt
 * @property {RunStatus} status
 * @property {number} total
 * @property {string[]} files
 * @property {string | null} error
 * @property {string} [finishedAt]
 * @property {string} [stoppedAt]
 * @property {string} [cancelledAt]
 * @property {boolean} [interrupted]
 * @property {boolean} [rubricChanged]
 * @property {string} [rubricApprovedAt]
 */

/**
 * @typedef {object} Progress
 * @property {Stage | 'idle'} stage
 * @property {number} done
 * @property {number} failed
 * @property {number} total
 * @property {string} [message]
 */

/**
 * @typedef {object} Review
 * @property {ReviewDecision | null} decision
 * @property {string} notes
 * @property {string} updatedAt
 */

/** @typedef {Record<string, Review>} Reviews */

/**
 * Response of GET /api/runs/:id
 * @typedef {object} RunDetails
 * @property {RunMeta} meta
 * @property {Rubric | null} rubric
 * @property {Results} results
 * @property {Reviews} reviews
 * @property {Progress | null} progress
 * @property {number | null} usageCost Cost of the tokens used so far, null when no prices are set.
 */

/**
 * Row of GET /api/runs
 * @typedef {RunMeta & { analyzed: number, topScore: number | null, top: { name: string, score: number }[], progress: Progress | null }} RunSummary
 */

/**
 * Response of GET /api/config
 * @typedef {object} AppConfig
 * @property {string} defaultFolder
 * @property {boolean} configured
 * @property {string | null} model
 */

/**
 * Response of GET /api/settings. The API key itself is never sent to the browser.
 * @typedef {object} Settings
 * @property {Record<string, string>} values
 * @property {Record<string, { hasKey: boolean, keyHint: string }>} keys Per API key setting: whether it is set and its last characters, for recognition.
 * @property {string[]} locked Settings set by environment variables, which the UI can't change.
 */

export {};
