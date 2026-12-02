<p align="center"><img src="public/logo.svg" alt="ResumeSift logo" width="72" height="72"></p>

# ResumeSift

_Find the top of the pile, and see why they're there._

ResumeSift is a local app that reads a folder of PDF resumes (and cover letters), compares each candidate against the requirements of a position using Azure OpenAI, and ranks them. For every requirement it explains the candidate's strengths and weaknesses, with supporting evidence from their documents, in a web UI.

**Why it's useful:** screening a large pile of resumes is slow, repetitive and inconsistent. ResumeSift does the first read for you, applying the same criteria to everyone, so you can see at a glance who looks strongest and why.

**It helps humans review, not decide.** The ranking and explanations are an aid to a human reviewer, not a verdict. Every score comes with reasoning you can check against the resume, so people stay in charge of the final decision. Questionnaire pages that may contain protected attributes are never sent to the LLM.

**[⬇ Download for macOS, Windows or Linux](https://github.com/deniskyashif/resume-sift/releases)**, with no installation required.

## Download and run

1. Download the zip for your platform from the [latest release](https://github.com/deniskyashif/resume-sift/releases/latest) and unzip it anywhere (a USB stick works too).
2. Run it. The app opens in your browser (default `http://localhost:3000`, or the next free port). Close the terminal window to stop it.
3. On first launch a setup page asks for your Azure OpenAI endpoint, API key and deployment. Use **Test connection** to check them, then save. You can change them later under **⚙ Settings**.

Settings are saved to the `.env` file next to the executable, which you can also edit by hand. Values set as environment variables take precedence and can't be changed from the settings page. Changing the deployment, tie margin or presentation weight only affects new analyses: each analysis keeps the settings it was created with.

Settings live in `.env` next to the executable. All other data is in a single `data/` folder next to it: `runs/` (results), `cache/` (LLM outputs), `uploads/`, and `resumes/` (default resume folder). To move or back up your data, copy `data/` and `.env`.

**Updating:** the release zip includes a blank `.env`, so don't unzip a new version over your existing folder: that would overwrite your settings. Instead, replace only the executable, or unzip into a new folder and copy over your `.env` and `data/`.

The builds are not code-signed, so the first launch needs one extra step:

- **macOS:** in Terminal, inside the unzipped folder, run
  `xattr -d com.apple.quarantine ./resumesift-macos-*`, then `./resumesift-macos-arm64` (Apple Silicon) or `./resumesift-macos-x64` (Intel).
  Alternatively try to open it once, then allow it under System Settings → Privacy & Security → "Open Anyway".
- **Windows:** if SmartScreen shows "Windows protected your PC", click **More info → Run anyway**.
- **Linux:** `chmod +x resumesift-linux-x64 && ./resumesift-linux-x64`.

**Privacy:** resumes and cover letters are sent only to the Azure OpenAI resource you configure. The server listens on `127.0.0.1` only. Questionnaire pages (which may contain protected attributes) are never sent to the LLM.

## Run from source

Requires Node.js 22.13 or newer (see `.nvmrc`).

```bash
npm install
npm start              # http://localhost:3000, asks for Azure OpenAI settings on first launch
npm run typecheck      # JSDoc type checking with TypeScript
npm test               # unit tests (also run before each commit and in the release workflow)
npm run eval           # measures AI judgement quality on labelled resumes; calls Azure, see eval/README.md
```

## Build executables

Requires [Bun](https://bun.sh).

```bash
bun install
bun run build                        # all platforms into dist/
bun scripts/build.js bun-darwin-arm64  # a single target
```

Pushing a tag like `v1.0.0` runs `.github/workflows/release.yml`, which builds all platforms and attaches the zips to a GitHub Release:

```bash
npm run release              # preview, confirm, bump, tag & push
npm run release -- --dry-run # preview only
npm run release -- --minor   # force a bump (--major / --minor / --patch)
```

The script picks the next version from commits since the last tag: `BREAKING CHANGE` / `feat!:` → major, `feat:` or subjects with add/new/introduce/support → minor, everything else → patch. It updates `package.json`, commits `chore(release): vX.Y.Z`, creates an annotated tag with grouped release notes and pushes it.

## How it works

See the [evaluation methodology](doc/METHODOLOGY.md) for full details.

1. **Segment**: each PDF is split into its attachments by the label at the top of each page (`Resume/CV:`, `Cover Letter`, `Structured Resume`, questionnaire). Only the resume and cover letter are used; the questionnaire (which contains protected attributes) is never sent to the LLM.
2. **Rubric**: the requirements prompt is turned into weighted must-have / nice-to-have criteria and dealbreakers (editable in the UI).
3. **Extract**: resume text → structured profile (LLM), plus layout signals measured from the PDF (pages, bullets, density, fonts, date formats…).
4. **Evaluate fit**: each criterion is judged `met` / `partial` / `not_met` with quoted evidence from the resume or cover letter, plus strengths, weaknesses, fit summary, recommendation and interview questions.
5. **Assess presentation**: the resume is scored 0-10 on conciseness, structure, readability, impact, consistency and ATS-friendliness, with an experience-aware length expectation and concrete issues.
6. **Score**: computed in code: `score = (1 − PRESENTATION_WEIGHT) × fitScore + PRESENTATION_WEIGHT × presentationScore × 10` (fit is 0–100, presentation is 0–10; default 15% presentation). Triggered dealbreakers disqualify.
7. **Break ties**: candidates whose scores are within `TIE_MARGIN` points (default 3) of each other are compared side by side by the LLM to order them within their group (marked ≈ for "close score"; it is not a quality mark). Candidates rated No or disqualified are never moved.

Scanned resumes are read with OCR by the same deployment, which must accept images (e.g. gpt-4o or gpt-4.1).

Results are stored in `runs/<id>/`. LLM outputs are cached in `cache/` by content, rubric and model, so re-scoring after a rubric edit reuses text, profile and presentation results, re-runs evaluation, and breaks ties again.

You can also record your own Yes/Maybe/No decisions and notes on each candidate, one at a time or for several selected candidates at once, filter the ranking by those decisions, and include them in the CSV export. Manual reviews stay separate from AI assessments and survive re-scoring.

Each candidate page explains its rank: the score breakdown, its rank by score alone, any tie-break and its reason, dealbreakers, and why a recommendation was capped. Candidates rated No despite a high fit score are flagged ⚑ so you can double-check them.

You can add resumes to a finished analysis by uploading them or by checking its folder for new PDFs. Only the new resumes are analyzed, and duplicates are skipped.

Before an analysis starts, the rubric review shows an estimate of model calls and tokens; the analysis page shows what was actually used. Set input and output prices per 1M tokens in **⚙ Settings** to see costs too.

## Keyboard shortcuts

The main screens support keyboard shortcuts for common actions, including navigating analyses and candidates, switching tabs, and recording review decisions. Press `?` on any screen to see the shortcuts available there. Shortcuts pause while you're typing in a field.

## Responsible use

ResumeSift is provided as is, without warranty. Its scores and rankings come from an AI model, can be wrong or biased, and are an aid to a human reviewer, not a hiring decision. You are responsible for complying with the employment, anti-discrimination, AI and data-protection laws that apply to you, and for having a lawful basis to process candidates' data. See [DISCLAIMER.md](DISCLAIMER.md) for details.

## License

Copyright (c) 2026 Denis Kyashif. Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). If you modify ResumeSift and offer it to others over a network, you must make your modified source available to them under the same license.

## Documentation

- [Evaluation methodology](doc/METHODOLOGY.md): segmentation, evidence rules, scoring, ranking and caching.
- [Architecture](doc/ARCHITECTURE.md): components, data storage, run lifecycle, API and configuration.

Detailed guides live in `doc/`; this README remains the entry point for setup and usage.
