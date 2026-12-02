# Architecture

ResumeSift is a single-process app, run from source with Node.js or distributed as a compiled Bun executable. It takes a job description and a set of PDF resumes. It turns the job description into a rubric, analyzes each resume with the configured model (Azure OpenAI, OpenAI or an OpenAI-compatible server), scores and ranks the candidates, and shows the results in a browser UI.

This document covers how the system is built and how data moves through it. For the scoring rules (criteria values, presentation dimensions, weights), see [METHODOLOGY.md](METHODOLOGY.md).

---

## 1. Overview

```
┌──────────────────────────── Browser (public/) ────────────────────────────┐
│  index.html      run.html            candidate.html       compare.html     │
│  new run +       ranking, rubric     candidate detail,    side-by-side     │
│  run list        editor, progress    PDF link             comparison       │
└───────┬───────────────┬───────────────────────────────────────────────────┘
        │ fetch (JSON)  │ EventSource (SSE)
┌───────▼───────────────▼────────────── server.js ──────────────────────────┐
│  Hono app (src/server/): /api/runs, /api/uploads, static files otherwise  │
└───────┬───────────────────────────────────────────────────────────────────┘
        │
┌───────▼──────────── src/pipeline.js (orchestration) ──────────────────────┐
│  startRun / resumeRun / rescoreRun → launch → execute → processFile ×N    │
│  in-memory progress map + EventEmitter per active run                     │
└──┬──────────────┬───────────────────┬───────────────────┬─────────────────┘
   │              │                   │                   │
┌──▼─────────┐ ┌──▼───────────────┐ ┌─▼──────────────┐ ┌──▼────────────────┐
│ src/pdf.js │ │ src/llm-tasks.js │ │ src/score.js   │ │ src/store.js      │
│ pdfjs text,│ │ prompts for the  │ │ deterministic  │ │ JSON files: runs/,│
│ segments,  │ │ 6 LLM tasks      │ │ scoring and    │ │ cache/, uploads/; │
│ layout     │ │      │           │ │ ranking        │ │ content-hash cache│
└────────────┘ │ ┌────▼─────────┐ │ └────────────────┘ └───────────────────┘
               │ │ src/llm.js   │ │
               │ │ client+retry │─┼──► Azure OpenAI / OpenAI / compatible
               │ └──────────────┘ │     (chat completions, JSON schema)
               │ src/schemas.js   │
               └──────────────────┘
```

**Key design choices**

- **Small dependencies, no build step, no database.** The server uses [Hono](https://hono.dev) on `node:http`. The browser UI uses [Preact](https://preactjs.com) with [htm](https://github.com/developit/htm) templates, loaded as plain ES modules from `public/vendor/` through an import map, so there is no bundler. Data lives in JSON files on disk. Runtime dependencies: `hono`, `@hono/node-server`, `openai`, `pdfjs-dist`.
- **Typed with JSDoc.** Shared data shapes (runs, rubrics, candidates, reviews) are defined in `src/types.js` and used by both server and browser code. `npm run typecheck` runs TypeScript over the JavaScript in strict mode.
- **The LLM judges and the code computes.** The model returns structured judgements (`met`/`partial`/`not_met`, 0–10 dimension scores). All numeric scores and the ranking are calculated in `score.js`, so they are reproducible.
- **Content-addressed caching.** Every expensive step is cached by a hash of its inputs. Repeat runs and rubric edits only redo the work whose inputs changed.
- **Privacy by segmentation.** Only the resume and cover letter pages go to the LLM. The questionnaire pages, which contain protected attributes, are never sent.

---

## 2. Components

| File                           | Responsibility                                                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.js`                    | Entry point: starts the HTTP server (port fallback), opens the browser in compiled builds                                                                             |
| `src/server/app.js`            | Hono app: mounts the API and static routes, maps errors to `{ error }` JSON                                                                                           |
| `src/server/routes/runs.js`    | Runs API: list/create/delete, details, reviews, rubric edits, stop/resume/cancel, SSE progress, PDF, CSV export                                                       |
| `src/server/routes/uploads.js` | PDF upload sessions                                                                                                                                                   |
| `src/server/routes/static.js`  | UI files from `public/` (or embedded assets in compiled builds), file streaming                                                                                       |
| `src/server/http.js`, `csv.js` | Request helpers (`fail`, `safeId`, JSON body parsing) and CSV export                                                                                                  |
| `src/types.js`                 | JSDoc type definitions shared by server and UI                                                                                                                        |
| `src/pipeline.js`              | Run lifecycle, concurrency pool, per-file processing, OCR, tie-breaks, adding resumes, cost estimates, progress events                                                |
| `src/pdf.js`                   | PDF text extraction (pdfjs), attachment segmentation, layout signal measurement, scanned-page detection and page images                                               |
| `src/png.js`                   | Minimal PNG encoder for page images sent to OCR                                                                                                                       |
| `src/llm-tasks.js`             | System prompts and inputs for: rubric, profile, evaluation, presentation, tie-break, OCR                                                                              |
| `src/schemas.js`               | Strict JSON schemas for each LLM output                                                                                                                               |
| `src/llm.js`                   | Azure OpenAI / OpenAI-compatible client, `completeJSON` with retry/backoff, temperature fallback and token usage tracking                                             |
| `src/score.js`                 | `computeScore` (fit + presentation blend, dealbreakers), `tieGroups`, `rankCandidates`                                                                                |
| `src/store.js`                 | Atomic JSON read/write, run storage, `cached()` helper, `sha()`                                                                                                       |
| `src/env.js`                   | App/data directory resolution, `.env` creation/loading/updating, compiled-build detection                                                                             |
| `src/settings.js`              | Settings read live from the environment, validation and saving for the settings page                                                                                  |
| `scripts/build.js`             | Embed UI assets and compile portable executables with Bun                                                                                                             |
| `public/`                      | Preact UI: one entry module per page (`js/index.js`, `run.js`, `candidate.js`, `compare.js`), shared components in `js/common.js`, keyboard shortcuts in `js/keys.js` |
| `public/vendor/`               | Vendored Preact, hooks and htm builds; refresh with `npm run vendor` after upgrading                                                                                  |

---

## 3. Data model and storage

All data lives in one `data/` folder, under the project root when running from source or next to the executable in compiled builds. Set the `DATA_DIR` environment variable before starting the app to override its location. `.env` is kept outside it, next to the app (override with `ENV_FILE`).

Inside `data/` (`resumes/` is the default resume folder):

```
runs/<runId>/
  meta.json       id, name, title, jobPrompt, folder, model, presentationWeight, tieMargin, status ('running' | 'review' | 'done' | 'stopped' | 'cancelled' | 'error'),
                  interrupted, total, files, usage { calls, inputTokens, outputTokens }, error, timestamps
  rubric.json     { title, summary, must_have[], nice_to_have[], dealbreakers[] }
  results.json    { candidates: Candidate[], partial: boolean }
  reviews.json    { [candidateId]: { decision: 'yes' | 'no' | 'maybe' | null, notes, updatedAt } }
cache/
  text-v3/<hash>.json        pdfToText output (text, coverLetter, segmentation, layout, scannedPages, pageTexts)
  ocr/<hash>.json            transcriptions of scanned pages
  profile/<hash>.json        extracted profile
  eval/<hash>.json           rubric evaluation
  presentation/<hash>.json   presentation assessment
  tiebreak/<hash>.json       order of one group of candidates with close scores
uploads/<uploadId>/*.pdf     files uploaded through the UI
```

`runId` is `YYYYMMDDHHmmss-xxxx`. All writes go through `writeJSON`, which writes a temp file and then renames it. Readers therefore never see a half-written file.

**Candidate** (one entry in `results.json`):

```
id                 sha of the PDF bytes (stable across runs)
file, path         original file name and absolute path
status             'done' | 'error'   (+ error message, attempts)
rubricKey          sha of the rubric used to score it (resume skips done files with a matching key)
pages, resumePages, coverLetterPages, segmentation, coverLetterIsResume, layout, ocrPages
profile            from extractProfile
evaluation         from evaluateCandidate (incl. `brief`: one-line "8y backend; Go/K8s; …" note, exported to CSV)
presentation       from assessPresentation
score, fitScore, presentationScore, mustMet/Total, niceMet/Total,
disqualified, triggeredDealbreakers                    from computeScore
tieBreak { group, anchor, position, size, margin, rationale }   from breakTies (close scores only)
rank, scoreRank                                        from rankCandidates (scoreRank = rank by score alone)
```

### Cache keys

| Cache                  | Key                                                                                   | Invalidated by                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `text-v{TEXT_VERSION}` | sha(PDF bytes)                                                                        | new PDF, or bumping `TEXT_VERSION`                                                           |
| `profile`              | sha(resumeText, model)                                                                | resume text or model change                                                                  |
| `eval`                 | sha(resumeText, coverLetter, sha(rubric), hiring guidelines, `EVAL_VERSION`, model)   | resume/cover-letter change, rubric/guidelines edit, prompt/schema version bump, model change |
| `presentation`         | sha(resumeText, coverLetter, `PRESENTATION_VERSION`, model)                           | prompt version bump, model change                                                            |
| `ocr`                  | sha(PDF bytes, scanned page numbers, `OCR_VERSION`, model)                            | new PDF, prompt version bump, model change                                                   |
| `tiebreak`             | sha(rubric, members' ids + evaluations + presentation scores, margin, version, model) | any member's judgements, the group, the margin or the model change                           |

---

## 4. Flows

### 4.1 Starting a run

```
Browser (index.js)                    server.js                  pipeline.js
──────────────────                    ─────────                  ───────────
[upload mode]
POST /api/uploads ──────────────────► mkdir uploads/<uuid>
                  ◄────────────────── { uploadId }
PUT /api/uploads/<uuid>/<file> ×N ──► write PDF (≤20 MB, .pdf only)

POST /api/runs {jobPrompt, name,
  uploadId | folder} ───────────────► resolve dir ─────────────► startRun()
                                                                   check LLM config
                                                                   listPdfs(dir)
                                                                   save meta (status=running)
                                                                   register emitter+progress
                                                                   launch() → execute() (not awaited)
                  ◄────────────────── 201 meta ◄─────────────────
redirect → /run?id=<runId>
```

In folder mode, the browser sends a server-side path (default `data/resumes`). The server reads that folder directly.

### 4.2 Pipeline (`launch` → `execute`)

```
1. Rubric      buildRubric(jobPrompt) ──LLM──► rubric.json; meta.title = rubric.title
               meta.status = review; emit stage=review; execute returns

   Review      (required, cannot be skipped) the user checks/edits the rubric in the UI and
               POST /api/runs/:id/rubric/approve (rubric) → approveRubric(): save rubric.json,
               status=running, launch again with the approved rubric
               emit stage=analyze

2. Analyze     pool(files, CONCURRENCY=8, processFile)
               after each file: emit progress; save partial results.json (at most every 2 s)

3. Tie-break   finalize(): tieGroups() groups qualified candidates not rated "no" whose scores are
               within TIE_MARGIN (3) points of the group's top score (at most 8 per group)
               ──LLM──► breakTie per group → tieBreak (position + rationale), cached
               rankCandidates → results.json (partial=false)

4. Done        meta.status = done; emit stage=done
               (on any thrown error: meta.status = error; emit stage=error)
```

The `active` map entry for a run is removed 60 s after it finishes.

Start, resume and re-score all go through one runner (`launch` → `execute`). It receives the file list, an optional rubric (built if missing) and the `prior` candidates from an earlier pass. Prior candidates that are `done` with the current rubric hash, or `error` with `attempts ≥ 2`, are kept as they are. Every other file is processed again.

### 4.2a Stop and resume

```
POST /api/runs/:id/stop    → controller.abort()
   • pool stops taking new files
   • in-flight LLM calls are cancelled (AbortSignal reaches completeJSON via AsyncLocalStorage;
     retry sleeps are cancelled too). Half-done candidates are dropped; completed
     steps may already be cached and can be reused on resume.
   • results.json saved (partial=true); meta.status = stopped; emit stage=stopped

POST /api/runs/:id/resume  → resumeRun()
   • reuse rubric.json (or build it if the stop happened during the rubric stage)
   • files = prior candidate paths ∪ PDFs currently in meta.folder
   • skip done files; retry failed ones; a file that has failed 2 times is skipped
     ("skipped after 2 attempts")
   • continue as a normal run → finalize (tie-breaks) → done
```

On startup, `markInterruptedRuns()` changes any run still marked `running` to `stopped` with `interrupted: true`, so a run cut off by a crash or restart can be resumed.

### 4.3 Per-resume processing (`processFile`)

```
read PDF ─► sha(bytes)
   │
   ▼
pdfToText  [cache: text]
   │  • pdfjs: text items per page, plus an image operator count
   │  • label in top 50pt of the page → section (resume / cover_letter / structured / questionnaire)
   │  • unlabeled pages inherit the previous section
   │  • fallbacks: resume_in_cover_letter, fallback (whole PDF), coverLetterIsResume
   │  • layoutSignals(resume pages): fonts, bullets, density, columns, dates, …
   │  • scannedPages: resume/cover-letter pages with an image and < 100 chars of text
   ▼
scanned pages? ──yes──► pageImages (largest image per page → PNG) ──LLM──► ocrPage per page
   │                    [cache: ocr]; transcriptions replace those pages' text; layout = null
   ▼
text < 200 chars? ──yes──► status=error ("not included in export" / "could not read the scan" / "empty")
   │ no
   ▼
extractProfile(resume text)            [cache: profile]      ──LLM
   │
   ├──────────────────────────────┬────────────────────────────── (parallel)
   ▼                              ▼
evaluateCandidate                 assessPresentation
 rubric + profile +                resume text + layout +
 resume + cover letter             years + cover letter
 [cache: eval]          ──LLM      [cache: presentation]  ──LLM
   │                              │
   └──────────────┬───────────────┘
                  ▼
           computeScore (no LLM) ─► candidate { status: done, … }
```

Resume text is cut to 30,000 characters and cover letter text to 8,000 before it is sent to the model. If one file throws, it becomes an `error` candidate and the rest of the run continues.

### 4.4 Scoring and ranking (`score.js`)

- `fitScore` is the weighted share of must-have and nice-to-have criteria met. Nice-to-have weights count at half value. `partial` counts as 0.5.
- `presentationScore` is the weighted average of six 0–10 dimensions.
- `score = (1 − PRESENTATION_WEIGHT) × fitScore + PRESENTATION_WEIGHT × presentationScore × 10`
- A triggered dealbreaker sets `disqualified`.
- `rankCandidates` sorts by: not disqualified first, then `score` (tie-broken candidates use their group's top score, then their tie-break position), then `mustMet`. Error candidates go last with `rank = null`. It also records `scoreRank`, the rank by score alone.

### 4.5 Live progress (SSE)

```
run.js                                 server.js                     pipeline.js
GET /api/runs/:id ────────────────────► meta + rubric + results + reviews + progress
if meta.status == running:
  EventSource /api/runs/:id/events ───► write current progress
                                        subscribe(emitter) ◄───────── emit({stage, done, failed, total, message})
                  ◄── data: {...} ───── forward each event; ": ping" every 15 s
  every ≥4 s: re-GET /api/runs/:id      (table fills in from partial results.json)
  on done/error: close, final reload
```

If the run is not active in memory, the stream sends `{stage: 'idle'}` and closes.

### 4.6 Editing the rubric (re-score)

```
run.js: PUT /api/runs/:id/rubric (edited rubric)
  → rescoreRun(): refuse if still running (409)
  → save rubric.json, status=running, new emitter
  → for each candidate path: processFile(file, newRubric)
        text, profile, presentation → cache hits
        eval → cache miss (rubric hash changed) → LLM
  → finalize() (tie-breaks again) → status=done
```

Only the evaluation and tie-break calls go back to the model, and tie-breaks only for groups whose members changed.

### 4.6a Adding resumes

```
POST /api/runs/:id/files {uploadId?}
  → addResumes(): refuse while running or if cancelled
  → candidates = PDFs in the upload (if any) ∪ new PDFs in meta.folder, minus files already in the run
  → skip files whose content hash matches a resume already in the run (reported as duplicates)
  → append to meta.files
  → done/error run: status=running, launch with prior = existing candidates (kept as they are)
    paused run or rubric awaiting review: picked up when it continues
```

### 4.6b Cost estimates

`POST /api/runs/:id/estimate {rubric?}` walks the files that would be processed (with the saved or the given rubric) and checks which model results are already cached. Uncached calls are estimated from the prompt and document lengths (about 4 characters per token) plus typical output sizes, with about one tie-break call per 8 candidates. The run page shows the estimate before a rubric is approved and in the re-score confirmation. Every model call adds its reported token usage to `meta.usage`, shown on the run page. With `PRICE_INPUT_PER_1M` and `PRICE_OUTPUT_PER_1M` set, both include a cost.

### 4.7 Viewing results

| Endpoint                         | Used by                 | Purpose                                                |
| -------------------------------- | ----------------------- | ------------------------------------------------------ |
| `GET /api/config`                | index                   | default folder, whether the model is configured, model |
| `GET /api/runs`                  | index                   | run list with analyzed count, top 3, live progress     |
| `GET /api/runs/:id`              | run, candidate, compare | meta, rubric, results, reviews, progress               |
| `PUT /api/runs/:id/reviews/:cid` | candidate               | save a manual decision and notes                       |
| `PUT /api/runs/:id/reviews`      | run                     | set one decision on several candidates, keep notes     |
| `POST /api/runs/:id/files`       | run                     | add uploaded PDFs or new PDFs from the folder          |
| `POST /api/runs/:id/estimate`    | run                     | approximate calls, tokens and cost to (re)process      |
| `DELETE /api/runs/:id`           | index                   | delete a run (409 if in progress)                      |
| `POST /api/runs/:id/stop`        | run                     | stop a running run (409 if not running)                |
| `POST /api/runs/:id/resume`      | run                     | resume a stopped, interrupted or failed run            |
| `GET /api/runs/:id/pdf/:cid`     | candidate               | stream the original PDF inline                         |
| `GET /api/runs/:id/export.csv`   | run                     | ranking export                                         |

The candidate and compare pages are client-side views of the same `GET /api/runs/:id` payload. The candidate page supports ←/→ navigation in rank order. The compare page shows the candidates selected on the run page (`?ids=a,b,c`).

Manual reviews are stored separately from model evaluations in `reviews.json`, so re-scoring does not overwrite them. The candidate page auto-saves decisions and notes (up to 5,000 characters), with Y/M/N shortcuts for decisions. The run table can filter and sort by review decision and search review notes, and set a decision on several selected candidates at once (buttons or Y/M/N). CSV exports include `review_decision` and `review_notes`. Reviews do not affect the computed score or ranking and are not sent to the model.

---

## 5. LLM integration (`llm.js`)

`LLM_PROVIDER` selects the client: `azure` (default) uses `AzureOpenAI`; `openai` uses the plain `OpenAI` client with an optional base URL, which covers OpenAI and OpenAI-compatible services and local servers (OpenRouter, Groq, Gemini's OpenAI endpoint, Ollama, LM Studio, vLLM, …).

`completeJSON({ system, user, schemaName, schema })` makes one chat completion call with `response_format: json_schema` and `strict: true`. The response is parsed as JSON and checked against the schema (`schemaError`), since not every provider enforces strict outputs.

- **Retries:** up to 6 attempts on network errors, 429 and 5xx responses, and responses that are not valid JSON or don't match the schema. It uses the `retry-after` header when present, otherwise exponential backoff capped at 30 s with jitter. Other 4xx errors fail right away. The SDK's own retries are turned off (`maxRetries: 0`).
- **JSON mode fallback:** if the server rejects `json_schema` output, the call is retried with `response_format: json_object` and the schema in the system prompt.
- **Temperature fallback:** if the model rejects the `temperature` parameter (some reasoning models do), the call is retried without it.
- **Calls per run:** 1 (rubric) + 3 per resume (profile, eval, presentation) + 1 per scanned page (OCR) + 1 per tie-break group, minus any cache hits.
- **Usage:** each call's reported prompt and completion tokens are added to the current run's `usage` (carried in `llmContext`).

---

## 6. Configuration

| Variable                                                                   | Default                       | Effect                                                                    |
| -------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------- |
| `LLM_PROVIDER`                                                             | `azure`                       | `azure` or `openai` (OpenAI or any OpenAI-compatible server)              |
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT` | (required for `azure`)        | Model access. The deployment name is also part of the cache keys.         |
| `AZURE_OPENAI_API_VERSION`                                                 | `2024-10-21`                  | API version                                                               |
| `OPENAI_MODEL`                                                             | (required for `openai`)       | Model name. Also part of the cache keys.                                  |
| `OPENAI_BASE_URL`, `OPENAI_API_KEY`                                        | OpenAI's API, (unset)         | Server URL; the key is needed unless a base URL is set (local servers)    |
| `PORT`                                                                     | `3000`                        | Initial HTTP port; tries up to 20 higher ports if occupied                |
| `DATA_DIR`                                                                 | `data/` next to project / exe | Data folder (runs, cache, uploads, resumes); set before startup           |
| `ENV_FILE`                                                                 | `.env` next to project / exe  | Location of the `.env` file; set before startup, not inside `.env`        |
| `NO_BROWSER`                                                               | (unset)                       | Any non-empty value disables automatic browser opening in compiled builds |
| `CONCURRENCY`                                                              | `8`                           | Resumes processed in parallel                                             |
| `TIE_MARGIN`                                                               | `3`                           | Score difference (points) within which candidates are tie-broken          |
| `PRICE_INPUT_PER_1M`, `PRICE_OUTPUT_PER_1M`                                | (unset)                       | Prices per 1M tokens, for cost estimates and usage cost                   |
| `PRESENTATION_WEIGHT`                                                      | `0.15`                        | Share of the final score that comes from presentation                     |

`src/env.js` loads `.env` from the app directory, creating it from `.env.example` or a built-in template if missing. Existing environment variables take precedence. `npm start` also loads `.env` from the current working directory via Node's `--env-file-if-exists` flag.

The settings page (`/settings`, backed by `GET`/`PUT /api/settings` and `POST /api/settings/test`) edits the same `.env`, keeping comments and order, and applies changes without a restart. The home page redirects to `/settings?setup=1` while the model is not configured. Each provider keeps its own variables, so switching back restores them. API keys are never sent to the browser. Keys set by real environment variables are shown read-only. Saving is refused while an analysis is running.

The provider, model, `TIE_MARGIN` and `PRESENTATION_WEIGHT` are recorded in each run's `meta.json` (`provider`, `model`, `tieMargin`, `presentationWeight`) when it is created; runs without `provider` are Azure runs. A run can't be continued while another provider is selected. Resuming or re-scoring a run uses those recorded values, so settings changes only affect new runs. The run's model is passed to LLM calls through `llmContext`. Endpoints, API keys, API version and `CONCURRENCY` always use the current settings.

---

## 7. Known limitations

- **Progress lives in memory only.** If the server restarts during a run, the run is marked `stopped` (interrupted) on the next startup. It does not resume by itself; the user has to click Resume.
- **Single process.** Concurrency is limited by `CONCURRENCY` and the provider's rate limits. There is no job queue.
- **No authentication.** Folder mode lets the client point the server at any local path. The tool is meant to run locally.
- **Uploads are never cleaned up.** Files in `uploads/` and entries in `cache/` stay until they are deleted by hand.
- **PDF heuristics.** Segmentation depends on the export's page labels. Scanned pages are read with OCR, which needs a deployment that accepts images.
