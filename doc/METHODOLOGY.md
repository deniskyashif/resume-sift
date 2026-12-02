# Evaluation methodology

Each candidate is assessed on two independent axes:

1. **Job fit**: how well the candidate matches the position's requirements (from the resume and the cover letter).
2. **Presentation**: how well the resume itself is written and laid out: structured, easy for a human to read, and to the point.

The two are combined into a single score used for ranking. Job fit dominates, and presentation separates candidates of similar fit.

For components, storage, configuration and API details, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 1. Document segmentation

Application exports bundle several attachments into one PDF. The first page of each attachment carries a label in the top ~50pt of the page:

| Label at top of page                                         | Section                 | Used for                                              |
| ------------------------------------------------------------ | ----------------------- | ----------------------------------------------------- |
| `Resume/CV: <file name>`                                     | **Resume**              | Job fit + presentation                                |
| `Cover Letter` / `Cover Letter: <file name>`                 | **Cover letter**        | Job fit (secondary evidence), short presentation note |
| `Structured Resume`                                          | Application-form data   | Ignored                                               |
| `Prescreening Questions`, `Acknowledgement`, `Certification` | Questionnaire           | **Ignored**                                           |
| _(no label, first page)_                                     | Application cover sheet | Ignored                                               |

Pages without a label inherit the section of the previous page. The label line itself is removed from the extracted text.

The questionnaire contains protected attributes (gender, nationality) and the application system's own scores. It is **never sent to the model**.

Fallbacks:

- **No `Resume/CV` section but a cover letter exists**: the candidate uploaded the resume in the cover-letter slot, so that document is treated as the resume (flagged `resume_in_cover_letter`).
- **No labels at all**: the whole PDF is treated as the resume (flagged `fallback`).
- **The cover letter is the same document as the resume**: the cover letter is ignored (`coverLetterIsResume`).

Flags are shown on the candidate page. The PDF viewer opens on the first resume page.

### Scanned resumes (OCR)

A resume or cover-letter page that holds an image but almost no text (under 100 characters) is treated as a scan. The largest image on the page is sent to the configured deployment, which transcribes it, and the transcription replaces the page's text. This needs a deployment that accepts images (e.g. gpt-4o or gpt-4.1).

- Only resume and cover-letter pages are read this way, so questionnaire pages are still never sent to the model.
- Layout signals come from the PDF's text positions, which a scan doesn't have, so presentation is assessed from the transcribed text alone and the candidate page says so.
- Transcription can contain recognition errors, which may affect quoted evidence.

---

## 2. Job fit

1. **Rubric**: the job description is turned into weighted criteria: _must have_ (weight 1–3), _nice to have_ (weight 1–3, counted at half value) and _dealbreakers_. The rubric is editable in the UI.
2. **Profile**: structured data (roles, skills, education, years of experience) is extracted from the **resume only**.
3. **Evaluation**: each criterion is judged `met` (1.0), `partial` (0.5) or `not_met` (0) using the resume and the cover letter, with a quoted piece of evidence and its source (`resume`, `cover_letter`, `both`).
   - The resume is the primary source. A claim supported **only** by the cover letter can be at most `partial`.
   - Protected attributes are ignored.

```
fitScore = 100 × Σ(weight × value) / Σ(weight)        (nice-to-have weights × 0.5)
```

A triggered dealbreaker disqualifies the candidate. Disqualified candidates are ranked last regardless of score.

The evaluator also receives the original hiring guidelines (the job prompt), not only the rubric. It counts experience only from roles whose actual function is the target role. Internships, assistant, academic and adjacent-function roles (data analysis, economics, research, etc.) don't count.

**Recommendation** (`strong_yes` / `yes` / `maybe` / `no`) is proposed by the model using explicit definitions, then capped in code by the critical (weight 3) must-haves:

- any critical must-have `not_met` → `no`
- two or more critical must-haves `partial` → at most `maybe`
- `strong_yes` requires every must-have `met`

The model's uncapped value is kept as `llm_recommendation`, and the candidate page explains any cap.

The recommendation and the score measure different things. The score is a weighted average over all criteria, while the recommendation hinges on the critical must-haves. A high-scoring candidate can therefore be `maybe` (two critical must-haves partial) or `no` (one not met).

A candidate rated `no` with a fit score of 60 or more is flagged ⚑ in the ranking, with the reason: usually a critical must-have that is not met, otherwise the model's own overall judgement. The ranking can be filtered to these cases so a reviewer can check them.

---

## 3. Presentation

Presentation is assessed on the **resume pages only**, independently of the job. It combines objective layout measurements with a model's reading of the text.

### 3.1 Layout signals (computed from the PDF, no AI)

| Signal                                                            | Meaning                                                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pages`, `words`, `words_per_page`                                | Length and density                                                                         |
| `lines`, `avg_line_chars`                                         | Line length                                                                                |
| `body_font_size`, `distinct_font_sizes`, `distinct_font_variants` | Typographic consistency and visual hierarchy                                               |
| `heading_lines`                                                   | Lines in a larger font or short ALL-CAPS lines (section headings)                          |
| `bullets`, `avg_bullet_words`, `bullets_over_two_lines`           | How scannable the bullets are; long bullets are harder to read                             |
| `dense_paragraphs`                                                | Blocks of 5+ consecutive non-bullet lines (walls of text)                                  |
| `multi_column_pages`                                              | Pages where most lines contain a wide horizontal gap (multi-column layout, ATS risk)       |
| `images`                                                          | Embedded images (photos, graphics, text rendered as images)                                |
| `last_page_fill`                                                  | How full the last page is (a mostly empty extra page suggests the resume could be trimmed) |
| `contact_on_first_page`                                           | Email / phone / LinkedIn present on the first page                                         |
| `date_styles`                                                     | Date formats in use. More than one means the formatting is inconsistent                    |

These are heuristics on extracted text positions, so they serve as **facts for the model to weigh**, not as direct deductions.

### 3.2 Model assessment

The model receives the resume text with line breaks kept, the layout signals and the candidate's years of experience. It scores six dimensions from 0 to 10 (10 exemplary, 7 good, 5 average, 3 poor) and is asked to be strict, so most resumes land between 4 and 8:

| Dimension            | Weight | What is assessed                                                                                                                                 |
| -------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Conciseness**      | 25%    | To the point, no fluff: generic summaries, buzzwords, repetition, filler, exhaustive tool lists, irrelevant or outdated detail, excessive length |
| **Structure**        | 20%    | Standard sections in a logical order; reverse-chronological; each role has title, organization and dates; important information first            |
| **Readability**      | 20%    | Easy to skim: bullets over paragraphs, bullets of 1–2 lines, sensible density and white space, clear heading hierarchy                           |
| **Impact**           | 20%    | Achievements with outcomes, scope and numbers vs. lists of duties                                                                                |
| **Consistency**      | 10%    | Date formats, tense, punctuation, capitalization; typos and grammar                                                                              |
| **ATS-friendliness** | 5%     | Real text, standard headings, no critical content in images or complex layouts                                                                   |

**Length expectation** (part of conciseness). Shorter resumes with well described details are preferred, and some leeway is given to senior candidates:

| Experience | Expected length                                                |
| ---------- | -------------------------------------------------------------- |
| < 5 years  | 1 page                                                         |
| 5–10 years | up to 2 pages                                                  |
| 10+ years  | 2 pages ideal, 3 acceptable only if dense with relevant detail |

Fluff and repetition are penalized more heavily than length alone. The model also returns a `length_verdict` (`too_short`, `appropriate`, `slightly_long`, `too_long`).

**Output**: per-dimension scores and comments, 3–8 issues (severity, dimension and a verbatim example), 1–4 positives, a summary, and a one-line note on the cover letter. The note is informational only. The cover letter is **not** scored for presentation, so candidates without one are not penalized.

### 3.3 Presentation score

The overall presentation score is computed in code from the dimension scores, not by the model:

```
presentationScore (0–10) = 0.25·conciseness + 0.20·structure + 0.20·readability
                         + 0.20·impact + 0.10·consistency + 0.05·ats
```

---

## 4. Final score and ranking

```
score = (1 − w) × fitScore + w × presentationScore × 10        w = PRESENTATION_WEIGHT (default 0.15)
```

1. Candidates are sorted by `score`. Disqualified candidates are placed last.
2. **Tie-breaks.** Scores a few points apart don't separate candidates meaningfully, so qualified candidates not rated `no` are grouped when their scores are within `TIE_MARGIN` points (default 3) of the group's highest score. Groups have at most 8 candidates. The model compares each group side by side, weighing the evidence for each criterion. It is told that **job fit is primary and presentation is secondary**, and receives the candidates in an arbitrary order, so their score order doesn't anchor it.
   - A tie-break only reorders candidates within their group. A candidate can never move past one outside its group, so a weak candidate is never compared with strong ones just to fill a list.
   - Each group's result is cached, so re-ranking the same candidates gives the same order.
   - If a group's comparison fails, that group keeps its score order.

Tie-broken candidates are marked ≈ ("close score"). The mark only means their order was set by a side-by-side comparison. It is not a quality signal and can appear at any score level; low scores tend to cluster, so they form tie groups more often. The candidate page explains every position: the score breakdown, the rank by score alone, the tie-break result and reason, any dealbreaker, and any recommendation cap.

The UI and the CSV export show `score`, `fitScore` and `presentationScore` separately, so reviewers can always see both factors.

---

## 5. Caching and re-scoring

| Step                         | Cache key                                                                          | Re-run when                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Text + segmentation + layout | PDF hash + extractor version                                                       | PDF changes or extractor logic changes                         |
| OCR of scanned pages         | PDF hash + scanned pages + prompt version + model                                  | PDF, prompt version or model changes                           |
| Profile                      | resume text + model                                                                | resume text or model changes                                   |
| Evaluation                   | resume + cover letter + rubric + hiring guidelines + prompt/schema version + model | any of those inputs changes                                    |
| Presentation                 | resume + cover letter + prompt version + model                                     | any of those inputs changes; rubric edits do not invalidate it |
| Tie-break                    | rubric + each member's evaluation and presentation score + margin + model          | group membership or any member's judgements change             |

Editing the rubric reuses the text, profile and presentation caches, re-runs evaluation for the changed rubric, and breaks ties again.

Changing `PRESENTATION_WEIGHT` changes only the scoring arithmetic, not the model inputs. It takes effect for candidates processed in a new run or after a rubric change; existing stored scores are not automatically recalculated, and submitting an unchanged rubric keeps already-completed candidates.

## 6. Limitations

- Visual quality (spacing, alignment, colour) is judged indirectly from text positions and font sizes, not from rendered images.
- Bold or italic text and true table structure are not detected reliably from PDF text.
- Hyperlinked contact details may appear only as their label (e.g. "LinkedIn", "Email").
- Scanned pages are read with OCR (see section 1), which needs a deployment that accepts images. Scans split across several images per page are read from the largest image only.
