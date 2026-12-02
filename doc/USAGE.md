# Usage

## Settings

On first launch a setup page asks which provider to use and for its connection details: Azure OpenAI (endpoint, API key and deployment), or OpenAI or a compatible service (base URL, API key and model). Leave the base URL empty for OpenAI itself, or point it at another server, e.g. `http://localhost:11434/v1` for Ollama; local servers usually need no API key. Pick a model that supports JSON output. Use **Test connection** to check them, then save. You can change them later under **⚙ Settings**.

Settings are saved to the `.env` file next to the executable, which you can also edit by hand. Values set as environment variables take precedence and can't be changed from the settings page. Changing the provider, model, tie margin or presentation weight only affects new analyses: each analysis keeps the settings it was created with, and can only be continued with the provider it was created with.

Scanned resumes are read with OCR by the same model, which must accept images (e.g. gpt-4o or gpt-4.1).

## Data location

All data is in a single `data/` folder next to the executable: `runs/` (results), `cache/` (LLM outputs), `uploads/`, and `resumes/` (default resume folder). To move or back up your data, copy `data/` and `.env`.

Results are stored in `runs/<id>/`. LLM outputs are cached in `cache/` by content, rubric and model, so re-scoring after a rubric edit reuses text, profile and presentation results, re-runs evaluation, and breaks ties again.

## Updating

The release zip includes a blank `.env`, so don't unzip a new version over your existing folder: that would overwrite your settings. Instead, replace only the executable, or unzip into a new folder and copy over your `.env` and `data/`.

## First launch of unsigned builds

- **macOS:** in Terminal, inside the unzipped folder, run
  `xattr -d com.apple.quarantine ./resumesift-macos-*`, then `./resumesift-macos-arm64` (Apple Silicon) or `./resumesift-macos-x64` (Intel).
  Alternatively try to open it once, then allow it under System Settings → Privacy & Security → "Open Anyway".
- **Windows:** if SmartScreen shows "Windows protected your PC", click **More info → Run anyway**.
- **Linux:** `chmod +x resumesift-linux-x64 && ./resumesift-linux-x64`.

## Reviewing candidates

- Record your own Yes/Maybe/No decisions and notes on each candidate, one at a time or for several selected candidates at once. Filter the ranking by those decisions and include them in the CSV export. Manual reviews stay separate from AI assessments and survive re-scoring.
- Each candidate page explains its rank: the score breakdown, its rank by score alone, any tie-break and its reason, dealbreakers, and why a recommendation was capped. Candidates rated No despite a high fit score are flagged ⚑ so you can double-check them.
- Add resumes to a finished analysis by uploading them or by checking its folder for new PDFs. Only the new resumes are analyzed, and duplicates are skipped.
- Before an analysis starts, the rubric review shows an estimate of model calls and tokens; the analysis page shows what was actually used. Set input and output prices per 1M tokens in **⚙ Settings** to see costs too.

## Keyboard shortcuts

The main screens support keyboard shortcuts for navigating analyses and candidates, switching tabs, and recording review decisions. Press `?` on any screen to see the shortcuts available there. Shortcuts pause while you're typing in a field.
