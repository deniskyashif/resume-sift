<h1><img src="public/logo.svg" alt="ResumeSift logo" width="36" height="36" align="absmiddle"> ResumeSift</h1>

_Find the top of the pile, and see why they're there._

ResumeSift is a local app that reads a folder of PDF resumes (and cover letters), compares each candidate against the requirements of a position using an AI model you choose (Azure OpenAI, OpenAI, or any OpenAI-compatible service or local server such as Ollama), and ranks them. It does the first read consistently for everyone, so a human reviewer can see who looks strongest and why.

- **Ranks** candidates against weighted must-have and nice-to-have requirements.
- **Explains** every requirement with strengths, weaknesses and quoted evidence from the documents.
- **Runs locally**: your data goes only to the model provider you configure, or nowhere at all with a local model.

https://github.com/user-attachments/assets/a62b8f71-8b7b-4b47-aa18-0e722ad80b91

**[⬇ Download for macOS, Windows or Linux](https://github.com/deniskyashif/resume-sift/releases/latest)**, no installation required.

## Quick start

**Prerequisite:** you need your own AI model connection: an API key for Azure OpenAI, OpenAI or any OpenAI-compatible service, or a local server such as Ollama. ResumeSift doesn't include or provide a model.

1. Unzip the [latest release](https://github.com/deniskyashif/resume-sift/releases/latest) anywhere.
2. Run the executable. The app opens in your browser (default `http://localhost:3000`). Close the terminal window to stop it.
3. On first launch, pick a provider and enter its connection details (for Azure: endpoint, API key and deployment; for OpenAI or compatible: an optional base URL, API key and model), then click **Test connection** and save.

The builds are not code-signed, so the first launch needs an extra step on macOS, Windows and Linux. See [Usage](doc/USAGE.md#first-launch-of-unsigned-builds).

## Features

- Editable rubric with dealbreakers, generated from your requirements prompt.
- Resume presentation scoring alongside fit.
- Tie-breaking by side-by-side comparison of close candidates.
- Your own Yes/Maybe/No decisions and notes, kept separate from the AI assessment.
- Per-candidate rank explanations, CSV export, adding resumes to finished analyses.
- Token and cost estimates, keyboard shortcuts (press `?`).

## How it works

1. **Segment** each PDF into resume, cover letter and questionnaire; the questionnaire is never sent to the LLM.
2. **Rubric**: turn the requirements into weighted criteria and dealbreakers.
3. **Extract** a structured profile and layout signals from the resume.
4. **Evaluate fit** per criterion (`met` / `partial` / `not_met`) with quoted evidence.
5. **Assess presentation** on a 0-10 scale.
6. **Score** in code from fit and presentation; dealbreakers disqualify.
7. **Break ties** between close scores with a side-by-side LLM comparison.

Details: [evaluation methodology](doc/METHODOLOGY.md).

## Run from source

Requires Node.js 22.13 or newer (see `.nvmrc`).

```bash
npm install
npm start              # http://localhost:3000
npm run typecheck      # JSDoc type checking with TypeScript
npm test               # unit tests
npm run eval           # measures AI judgement quality; calls the model, see eval/README.md
```

## Documentation

- [Usage](doc/USAGE.md): settings, data location, updating, reviewing candidates, shortcuts.
- [Evaluation methodology](doc/METHODOLOGY.md): segmentation, evidence rules, scoring, ranking and caching.
- [Architecture](doc/ARCHITECTURE.md): components, data storage, run lifecycle, API and configuration.
- [Building and releasing](doc/RELEASING.md).

## Responsible use

Scores and rankings come from an AI model, can be wrong or biased, and are an aid to a human reviewer, not a hiring decision. You are responsible for complying with the laws that apply to you. See [DISCLAIMER.md](DISCLAIMER.md).

## License

Copyright (c) 2026 Denis Kyashif. Licensed under [AGPL-3.0-only](LICENSE).
