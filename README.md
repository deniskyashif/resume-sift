# Resume Reviewer

Analyzes a folder of PDF resumes against position requirements using Azure OpenAI, ranks candidates, and explains strengths/weaknesses per requirement in a web UI.

## Setup

```bash
npm install
cp .env.example .env   # fill in endpoint, API key, deployment
npm start              # http://localhost:3000
```

## How it works

See [METHODOLOGY.md](METHODOLOGY.md) for full details.

1. **Segment**: each PDF is split into its attachments by the label at the top of each page (`Resume/CV:`, `Cover Letter`, `Structured Resume`, questionnaire). Only the resume and cover letter are used; the questionnaire (which contains protected attributes) is never sent to the LLM.
2. **Rubric**: the requirements prompt is turned into weighted must-have / nice-to-have criteria and dealbreakers (editable in the UI).
3. **Extract**: resume text → structured profile (LLM), plus layout signals measured from the PDF (pages, bullets, density, fonts, date formats…).
4. **Evaluate fit**: each criterion is judged `met` / `partial` / `not_met` with quoted evidence from the resume or cover letter, plus strengths, weaknesses, fit summary, recommendation and interview questions.
5. **Assess presentation**: the resume is scored 0-10 on conciseness, structure, readability, impact, consistency and ATS-friendliness, with an experience-aware length expectation and concrete issues.
6. **Score**: computed in code: `score = (1 − PRESENTATION_WEIGHT) × fit + PRESENTATION_WEIGHT × presentation` (default 15% presentation). Triggered dealbreakers disqualify.
7. **Rerank**: the top `RERANK_TOP` candidates are compared side by side by the LLM to refine their order (marked ★).

Results are stored in `runs/<id>/`. LLM outputs are cached in `cache/` by content, rubric and model, so re-scoring after a rubric edit only re-runs the evaluation step.
