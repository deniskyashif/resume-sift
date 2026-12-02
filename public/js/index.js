import { html, render, useEffect, useRef, useState } from './lib/html.js';
import {
  api,
  errorMessage,
  fmtDate,
  Header,
  scoreColor,
  runUrl,
  Dropzone,
  uploadFiles,
  showAlert,
  showConfirm,
  showToast,
} from './common.js';
import { useKeys, useRowCursor, focusInput } from './keys.js';

/** @typedef {import('../../src/types.js').AppConfig} AppConfig */
/** @typedef {import('../../src/types.js').RunSummary} RunSummary */
/** @typedef {import('../../src/types.js').RunMeta} RunMeta */
/**
 * @typedef {{
 *   path: string,
 *   parent: string | null,
 *   folders: string[],
 *   pdfs: number,
 *   files?: string[],
 *   counts?: Record<string, number>,
 *   shortcuts?: { label: string, path: string }[],
 * }} Listing
 */
/**
 * @typedef {{
 *   state: 'idle' | 'checking' | 'ok' | 'missing' | 'empty',
 *   pdfs?: number,
 * }} FolderCheck
 */

const LAST_FOLDER_KEY = 'lastFolder';
const DRAFT_KEY = 'newRunDraft';
const DRAFT_SAVE_MS = 300;
const FOLDER_CHECK_MS = 400;

const TEMPLATE = `Position: 

Must have:
- 

Nice to have:
- 

Dealbreakers:
- 
`;

/** Folders created for uploaded PDFs live in the app's data/uploads/<id> folder. */
const isUploadFolder = (/** @type {string} */ dir) => /[\\/]uploads[\\/][^\\/]+[\\/]?$/.test(dir);

/** @returns {{ name: string, prompt: string } | null} */
function readDraft() {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
  } catch {
    return null;
  }
}

/** @param {{ name: string, prompt: string }} draft */
function saveDraft(draft) {
  if (!draft.name && !draft.prompt) {
    localStorage.removeItem(DRAFT_KEY);
  } else {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  }
}

/** @param {number} n */
const pdfLabel = (n) => `${n} PDF${n === 1 ? '' : 's'}`;

/**
 * Modal that browses the server's folders and returns the chosen one.
 * @param {{ start: string, onPick: (path: string) => void, onClose: () => void }} props
 */
function FolderPicker({ start, onPick, onClose }) {
  const dialogRef = useRef(/** @type {HTMLDialogElement | null} */ (null));
  const [listing, setListing] = useState(/** @type {Listing | null} */ (null));
  const [pathInput, setPathInput] = useState('');
  const [error, setError] = useState('');

  /**
   * @param {string} [target]
   * @param {boolean} [fallback] Load the default folder when the target cannot be read.
   */
  async function load(target, fallback = true) {
    try {
      /** @type {Listing} */
      const next = await api(`/api/browse?path=${encodeURIComponent(target || '')}`);
      setListing(next);
      setPathInput(next.path);
      setError('');
    } catch (err) {
      if (target && fallback) {
        return load();
      }
      setError(errorMessage(err));
    }
  }

  useEffect(() => {
    dialogRef.current?.showModal();
    load(start);
  }, []);

  /** @param {string} name */
  const child = (name) => `${listing?.path.replace(/[\\/]$/, '')}${listing?.path.includes('\\') ? '\\' : '/'}${name}`;

  /** @param {KeyboardEvent} e */
  function onPathKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      load(pathInput.trim(), false);
    }
  }

  return html`<dialog class="modal folder-picker" ref=${dialogRef} onClose=${onClose}>
    <h3>Choose a folder</h3>
    ${
      listing?.shortcuts?.length
        ? html`<div class="row folder-shortcuts">
            ${listing.shortcuts.map(
              (s) =>
                html`<button type="button" class="small" title=${s.path} onClick=${() => load(s.path)}>
                  ${s.label}
                </button>`,
            )}
          </div>`
        : null
    }
    <input
      type="text"
      class="folder-path-input"
      aria-label="Folder path (press Enter to open)"
      value=${pathInput}
      placeholder="…"
      onInput=${(/** @type {Event} */ e) => setPathInput(/** @type {HTMLInputElement} */ (e.currentTarget).value)}
      onKeyDown=${onPathKey}
    />
    <ul class="folder-list">
      ${
        listing?.parent &&
        html`<li>
          <button type="button" onClick=${() => load(listing.parent || undefined)}>↑ ..</button>
        </li>`
      }
      ${listing?.folders.map((name) => {
        const n = listing.counts?.[name];
        return html`<li>
          <button type="button" onClick=${() => load(child(name))}>
            📁 ${name} ${n ? html`<span class="muted small folder-count">${pdfLabel(n)}</span>` : null}
          </button>
        </li>`;
      })}
      ${listing?.files?.map((name) => html`<li class="folder-file muted small" title=${name}>📄 ${name}</li>`)}
      ${
        listing &&
        !listing.folders.length &&
        !listing.files?.length &&
        html`<li class="muted small">No subfolders or PDFs</li>`
      }
    </ul>
    ${error && html`<p style="color:var(--red)" role="alert">${error}</p>`}
    <div class="muted small" style="margin-bottom:14px">
      ${listing ? `${pdfLabel(listing.pdfs)} in this folder` : ''}
    </div>
    <div class="modal-actions">
      <button type="button" onClick=${() => dialogRef.current?.close()}>Cancel</button>
      <button
        type="button"
        class="primary"
        disabled=${!listing}
        onClick=${() => {
          onPick(/** @type {Listing} */ (listing).path);
          dialogRef.current?.close();
        }}
      >
        Select this folder
      </button>
    </div>
  </dialog>`;
}

/** @param {{ check: FolderCheck }} props */
function FolderStatus({ check }) {
  if (check.state === 'checking') {
    return html`<span class="muted small folder-status">Checking…</span>`;
  }
  if (check.state === 'ok') {
    return html`<span class="small folder-status ok">✓ ${pdfLabel(check.pdfs || 0)} found</span>`;
  }
  if (check.state === 'missing') {
    return html`<span class="small folder-status bad">Folder not found</span>`;
  }
  if (check.state === 'empty') {
    return html`<span class="small folder-status bad">No PDFs in this folder</span>`;
  }
  return null;
}

/**
 * @param {{
 *   config: AppConfig | null,
 *   runs: RunSummary[] | null,
 *   nameRef: any,
 *   promptRef: any,
 * }} props
 */
function NewRunForm({ config, runs, nameRef, promptRef }) {
  const [source, setSource] = useState(
    /** @type {'folder' | 'upload'} */ (localStorage.getItem(LAST_FOLDER_KEY) ? 'folder' : 'upload'),
  );
  const [folder, setFolder] = useState('');
  const [check, setCheck] = useState(/** @type {FolderCheck} */ ({ state: 'idle' }));
  const [picking, setPicking] = useState(false);
  const [files, setFiles] = useState(/** @type {File[]} */ ([]));
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reuse, setReuse] = useState('');
  const saveTimer = useRef(/** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined));

  /**
   * Copies requirements (and folder, unless it was an upload) from an earlier run.
   * @param {string} id
   * @param {boolean} copyName
   */
  async function copyFromRun(id, copyName) {
    try {
      /** @type {{ meta: RunMeta }} */
      const { meta } = await api(`/api/runs/${encodeURIComponent(id)}`);
      promptRef.current.value = meta.jobPrompt || '';
      if (copyName) {
        const base = meta.name || meta.title;
        nameRef.current.value = base ? `${base} (copy)` : '';
      }
      if (meta.folder && !isUploadFolder(meta.folder)) {
        setSource('folder');
        setFolder(meta.folder);
      }
      persistDraft();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  useEffect(() => {
    const from = new URLSearchParams(location.search).get('from');
    if (from) {
      copyFromRun(from, true);
      return;
    }
    const draft = readDraft();
    if (draft) {
      nameRef.current.value = draft.name || '';
      promptRef.current.value = draft.prompt || '';
    }
  }, []);

  useEffect(() => {
    if (config && !folder) {
      setFolder(localStorage.getItem(LAST_FOLDER_KEY) || config.defaultFolder);
    }
  }, [config]);

  useEffect(() => {
    if (source !== 'folder' || !folder.trim()) {
      setCheck({ state: 'idle' });
      return;
    }
    setCheck({ state: 'checking' });
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        /** @type {Listing} */
        const listing = await api(`/api/browse?path=${encodeURIComponent(folder.trim())}`);
        if (!cancelled) {
          setCheck(listing.pdfs ? { state: 'ok', pdfs: listing.pdfs } : { state: 'empty' });
        }
      } catch {
        if (!cancelled) {
          setCheck({ state: 'missing' });
        }
      }
    }, FOLDER_CHECK_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, folder]);

  function persistDraft() {
    saveDraft({
      name: nameRef.current?.value || '',
      prompt: promptRef.current?.value || '',
    });
  }

  function scheduleDraft() {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(persistDraft, DRAFT_SAVE_MS);
  }

  async function insertTemplate() {
    const el = promptRef.current;
    if (el.value.trim()) {
      const ok = await showConfirm('Your current requirements will be replaced with an empty template.', {
        title: 'Replace requirements?',
        confirmLabel: 'Replace',
      });
      if (!ok) {
        return;
      }
    }
    el.value = TEMPLATE;
    persistDraft();
    focusInput(el);
  }

  /** @param {Event} e */
  function onReuse(e) {
    const id = /** @type {HTMLSelectElement} */ (e.currentTarget).value;
    setReuse(id);
    if (id) {
      copyFromRun(id, false).then(() => setReuse(''));
    }
  }

  /** @param {SubmitEvent} e */
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      /** @type {{ jobPrompt: string, name: string, uploadId?: string, folder?: string }} */
      const body = {
        jobPrompt: promptRef.current.value,
        name: nameRef.current.value,
      };
      if (source === 'upload') {
        if (!files.length) {
          throw new Error('Select at least one PDF');
        }
        body.uploadId = await uploadFiles(files, setStatus);
      } else {
        body.folder = folder;
      }
      setStatus('Starting…');
      const meta = await api('/api/runs', { method: 'POST', body: JSON.stringify(body) });
      if (source === 'folder') {
        localStorage.setItem(LAST_FOLDER_KEY, folder);
      }
      clearTimeout(saveTimer.current);
      localStorage.removeItem(DRAFT_KEY);
      location.href = runUrl(meta.id);
    } catch (err) {
      setStatus('');
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const folderInvalid = source === 'folder' && (check.state === 'missing' || check.state === 'empty');
  const reusable = (runs || []).filter((r) => r.status !== 'running');

  return html`<form onSubmit=${submit}>
    <div style="margin-bottom:14px">
      <label for="name">Run name <span class="muted small">(optional)</span></label>
      <input
        type="text"
        id="name"
        ref=${nameRef}
        placeholder="e.g. Senior Backend Engineer – Q1 hiring"
        onInput=${scheduleDraft}
      />
    </div>
    <div style="margin-bottom:14px">
      <div class="row prompt-head">
        <label for="prompt">Position requirements</label>
        <div class="row prompt-tools">
          <button type="button" class="small" onClick=${insertTemplate}>Insert template</button>
          ${
            reusable.length
              ? html`<select
                  aria-label="Reuse requirements from a previous analysis"
                  value=${reuse}
                  onChange=${onReuse}
                >
                  <option value="">Reuse from…</option>
                  ${reusable.map((r) => html`<option value=${r.id}>${r.name || r.title || 'Untitled'}</option>`)}
                </select>`
              : null
          }
        </div>
      </div>
      <textarea
        id="prompt"
        ref=${promptRef}
        required
        aria-describedby="prompt-hint"
        onInput=${scheduleDraft}
        placeholder=${'We are hiring a Senior Backend Engineer...\nMust have:\n- 5+ years of experience with Python or Go\n- Experience designing distributed systems\nNice to have:\n- Kubernetes, AWS\n...'}
      ></textarea>
      <div id="prompt-hint" class="muted small">
        You'll review and edit the generated rubric before any resumes are scored.
      </div>
    </div>
    <label>Resumes</label>
    <div class="row" style="margin-bottom:10px">
      <label class="check"
        ><input type="radio" name="source" checked=${source === 'folder'} onChange=${() => setSource('folder')} />
        Folder</label
      >
      <label class="check"
        ><input type="radio" name="source" checked=${source === 'upload'} onChange=${() => setSource('upload')} />
        Upload PDFs</label
      >
    </div>
    ${
      source === 'folder'
        ? html`<div class="row folder-row">
              <input
                type="text"
                style="flex:1;min-width:0"
                aria-label="Resume folder"
                aria-describedby="folder-status"
                value=${folder}
                onInput=${(/** @type {Event} */ e) => setFolder(/** @type {HTMLInputElement} */ (e.currentTarget).value)}
              />
              <button type="button" onClick=${() => setPicking(true)}>Browse…</button>
            </div>
            <div id="folder-status" aria-live="polite">
              <${FolderStatus} check=${check} />
            </div>
            ${
              picking &&
              html`<${FolderPicker} start=${folder} onPick=${setFolder} onClose=${() => setPicking(false)} />`
            }`
        : html`<${Dropzone} onFiles=${setFiles} count=${files.length} />
            <div class="muted small" style="margin-top:6px">
              Uploaded files are copied into the app's local data folder on this computer.
            </div>`
    }
    <div class="row" style="margin-top:16px">
      <button class="primary" type="submit" disabled=${busy || folderInvalid}>▶ Start analysis</button>
      <span class="muted" role="status" aria-live="polite">
        ${error ? html`<span style="color:var(--red)" role="alert">${error}</span>` : status}
      </span>
    </div>
  </form>`;
}

/** @param {{ r: RunSummary }} props */
function RunStatus({ r }) {
  if (r.status === 'running') {
    return html`<span class="badge maybe">Running ${r.progress ? `${r.progress.done}/${r.progress.total}` : ''}</span>`;
  }
  if (r.status === 'review') {
    return html`<a class="review-link" href=${runUrl(r.id)} title="Rubric is waiting for your approval">Review →</a>`;
  }
  if (r.status === 'stopped') {
    return html`<span class="badge maybe" title=${r.interrupted ? 'Interrupted by server restart' : 'Paused'}
      >Paused ${r.analyzed}/${r.total}</span
    >`;
  }
  if (r.status === 'cancelled') {
    return html`<span class="badge no">Cancelled ${r.analyzed}/${r.total}</span>`;
  }
  if (r.status === 'error') {
    return html`<span class="badge no" title=${r.error || ''}>Error</span>`;
  }
  return html`<span class="badge strong_yes">Done</span>`;
}

/** @param {string} iso */
function relativeTime(iso) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) {
    return 'just now';
  }
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.round(mins / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d ago` : fmtDate(iso);
}

/** @param {RunSummary} r */
const isPartial = (r) => r.total > 0 && r.analyzed < r.total;

/**
 * @param {{
 *   runs: RunSummary[] | null,
 *   hasAny: boolean,
 *   cur: string | null,
 *   onDelete: (id: string) => void,
 *   onClearFilters: () => void,
 * }} props
 */
function RunList({ runs, hasAny, cur, onDelete, onClearFilters }) {
  if (!runs) {
    return html`<div class="empty">Loading…</div>`;
  }
  if (!hasAny) {
    return html`<div class="empty">
      <p>Welcome! Describe a position in the form above and pick some resumes to run your first analysis.</p>
      <p><a href="/how-it-works">How it works</a></p>
    </div>`;
  }
  if (!runs.length) {
    return html`<div class="empty">
      <p>No analyses match.</p>
      <button type="button" onClick=${onClearFilters}>Clear filters</button>
    </div>`;
  }
  return html`<table>
    <thead>
      <tr>
        <th>Position</th>
        <th>Created</th>
        <th>Status</th>
        <th>Candidates</th>
        <th>Top candidates</th>
        <th><span class="sr-only">Actions</span></th>
      </tr>
    </thead>
    <tbody>
      ${runs.map(
        (r) =>
          html`<tr key=${r.id} data-id=${r.id} class=${'run-row' + (cur === r.id ? ' kb-cur' : '')}>
            <td>
              <a href=${runUrl(r.id)}><b>${r.name || r.title || 'Untitled'}</b></a>
              ${r.name && r.title && html`<div class="small muted">${r.title}</div>`}
            </td>
            <td class="muted nowrap" title=${fmtDate(r.createdAt)}>${relativeTime(r.createdAt)}</td>
            <td><${RunStatus} r=${r} /></td>
            <td>
              <div class="progress-label">${r.analyzed}/${r.total}</div>
              <div class=${'progress' + (isPartial(r) ? ' partial' : '')}>
                <span style=${{ width: `${r.total ? Math.round((r.analyzed / r.total) * 100) : 0}%` }}></span>
              </div>
            </td>
            <td>
              ${[...r.top]
                .sort((x, y) => y.score - x.score)
                .map(
                  (t) =>
                    html`<span class="tag score-chip" style=${{ '--chip': scoreColor(t.score) }}
                      >${t.name} <b>${Math.round(t.score)}</b></span
                    >`,
                )}
            </td>
            <td style="text-align:right">
              <button
                class="icon-btn"
                title="Delete analysis"
                aria-label=${`Delete analysis ${r.name || r.title || ''}`.trim()}
                onClick=${() => onDelete(r.id)}
              >
                ✕
              </button>
            </td>
          </tr>`,
      )}
    </tbody>
  </table>`;
}

const PAGE_SIZE = 10;

/** Pending deletes that have not been sent yet (Undo window still open). */
const pendingDeletes = new Set(/** @type {string[]} */ ([]));

function flushPendingDeletes() {
  for (const id of pendingDeletes) {
    fetch(`/api/runs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      keepalive: true,
    });
  }
  pendingDeletes.clear();
}

function App() {
  const [config, setConfig] = useState(/** @type {AppConfig | null} */ (null));
  const [runs, setRuns] = useState(/** @type {RunSummary[] | null} */ (null));
  const [hidden, setHidden] = useState(/** @type {Set<string>} */ (new Set()));
  const nameRef = useRef(/** @type {HTMLInputElement | null} */ (null));
  const promptRef = useRef(/** @type {HTMLTextAreaElement | null} */ (null));
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const live = (runs || [])
    .filter((r) => !hidden.has(r.id))
    .sort((a, b) => Number(b.status === 'review') - Number(a.status === 'review'));
  const filtered = live.filter((r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) {
      return false;
    }
    const q = query.trim().toLowerCase();
    return !q || `${r.name || ''} ${r.title || ''}`.toLowerCase().includes(q);
  });
  const visible = showAll || query || statusFilter !== 'all' ? filtered : filtered.slice(0, PAGE_SIZE);
  const cursor = useRowCursor(visible.map((r) => r.id));

  const loadRuns = () => api('/api/runs').then(setRuns);
  useEffect(() => {
    api('/api/config').then((/** @type {AppConfig} */ c) => {
      if (!c.configured) {
        location.replace('/settings?setup=1');
      } else {
        setConfig(c);
      }
    });
    loadRuns();
    addEventListener('pagehide', flushPendingDeletes);
    return () => removeEventListener('pagehide', flushPendingDeletes);
  }, []);

  /**
   * @param {string} id
   * @param {boolean} [on]
   */
  const setHiddenId = (id, on = true) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });

  /** @param {string} id */
  async function deleteRun(id) {
    if (pendingDeletes.has(id)) {
      return;
    }
    pendingDeletes.add(id);
    setHiddenId(id);
    const undone = await showToast('Analysis deleted', { action: 'Undo' });
    if (!pendingDeletes.has(id)) {
      // Already flushed on pagehide.
      return;
    }
    pendingDeletes.delete(id);
    if (undone) {
      setHiddenId(id, false);
      return;
    }
    try {
      await api(`/api/runs/${id}`, { method: 'DELETE' });
      await loadRuns();
    } catch (err) {
      setHiddenId(id, false);
      showAlert(errorMessage(err));
    }
  }

  function clearFilters() {
    setQuery('');
    setStatusFilter('all');
  }

  const open = () => {
    const id = cursor.current();
    if (id) {
      location.href = runUrl(id);
    }
  };
  useKeys([
    { keys: 'j', desc: 'next analysis', hint: true, run: () => cursor.move(1) },
    { keys: 'k', desc: 'previous analysis', hint: true, run: () => cursor.move(-1) },
    { keys: 'gg', desc: 'first analysis', run: () => cursor.to(true) },
    { keys: 'G', desc: 'last analysis', run: () => cursor.to(false) },
    { keys: 'Enter', label: 'Enter / o', desc: 'open analysis', hint: true, run: open },
    { keys: 'o', desc: 'open analysis', run: open },
    {
      keys: 'dd',
      desc: 'delete analysis',
      run: () => {
        const id = cursor.current();
        if (id) {
          deleteRun(id);
        }
      },
    },
    { keys: 'i', desc: 'new analysis: focus requirements', hint: true, run: () => focusInput(promptRef.current) },
    { keys: 'a', desc: 'new analysis: focus name', run: () => focusInput(nameRef.current) },
    { keys: '/', desc: 'focus requirements', run: () => focusInput(promptRef.current) },
  ]);

  return html`
    <${Header} />
    <main>
      <section class="panel">
        <h1>New analysis</h1>
        <p class="muted">
          Describe the position and its requirements. Resumes will be scored against a rubric generated from this text.
        </p>
        <${NewRunForm} config=${config} runs=${runs} nameRef=${nameRef} promptRef=${promptRef} />
      </section>
      <section class="panel">
        <div class="row list-head">
          <h2>Previous analyses</h2>
          <div class="row list-filters">
            <input
              type="search"
              placeholder="Search analyses…"
              aria-label="Search analyses"
              value=${query}
              onInput=${(/** @type {Event} */ e) => setQuery(/** @type {HTMLInputElement} */ (e.currentTarget).value)}
            />
            <select
              aria-label="Filter by status"
              value=${statusFilter}
              onChange=${(/** @type {Event} */ e) => setStatusFilter(/** @type {HTMLSelectElement} */ (e.currentTarget).value)}
            >
              <option value="all">All statuses</option>
              <option value="done">Done</option>
              <option value="running">Running</option>
              <option value="review">Review rubric</option>
              <option value="stopped">Paused</option>
              <option value="cancelled">Cancelled</option>
              <option value="error">Error</option>
            </select>
          </div>
        </div>
        <${RunList}
          runs=${runs && visible}
          hasAny=${live.length > 0}
          cur=${cursor.current()}
          onDelete=${deleteRun}
          onClearFilters=${clearFilters}
        />
        ${
          runs && !showAll && !query && statusFilter === 'all' && filtered.length > PAGE_SIZE
            ? html`<div class="show-more">
                <button onClick=${() => setShowAll(true)}>Show all ${filtered.length} analyses</button>
              </div>`
            : null
        }
      </section>
    </main>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById('app')));
