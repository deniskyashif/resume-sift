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
} from './common.js';
import { useKeys, useRowCursor, focusInput } from './keys.js';

/** @typedef {import('../../src/types.js').AppConfig} AppConfig */
/** @typedef {import('../../src/types.js').RunSummary} RunSummary */

const LAST_FOLDER_KEY = 'lastFolder';

/**
 * Modal that browses the server's folders and returns the chosen one.
 * @param {{ start: string, onPick: (path: string) => void, onClose: () => void }} props
 */
function FolderPicker({ start, onPick, onClose }) {
  const dialogRef = useRef(/** @type {HTMLDialogElement | null} */ (null));
  const [listing, setListing] = useState(
    /** @type {{ path: string, parent: string | null, folders: string[], pdfs: number } | null} */ (null),
  );
  const [error, setError] = useState('');

  /** @param {string} [target] */
  async function load(target) {
    try {
      setListing(await api(`/api/browse?path=${encodeURIComponent(target || '')}`));
      setError('');
    } catch (err) {
      if (target) {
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

  return html`<dialog class="modal folder-picker" ref=${dialogRef} onClose=${onClose}>
    <h3>Choose a folder</h3>
    <div class="folder-path" title=${listing?.path || ''}>${listing?.path || '…'}</div>
    <ul class="folder-list">
      ${listing?.parent && html`<li><button type="button" onClick=${() => load(listing.parent || undefined)}>↑ ..</button></li>`}
      ${listing?.folders.map(
        (name) => html`<li><button type="button" onClick=${() => load(child(name))}>📁 ${name}</button></li>`,
      )}
      ${listing && !listing.folders.length && html`<li class="muted small">No subfolders</li>`}
    </ul>
    ${error && html`<p style="color:var(--red)">${error}</p>`}
    <div class="muted small" style="margin-bottom:14px">
      ${listing ? `${listing.pdfs} PDF${listing.pdfs === 1 ? '' : 's'} in this folder` : ''}
    </div>
    <div class="modal-actions">
      <button type="button" onClick=${() => dialogRef.current?.close()}>Cancel</button>
      <button
        type="button"
        class="primary"
        disabled=${!listing}
        onClick=${() => {
          onPick(/** @type {any} */ (listing).path);
          dialogRef.current?.close();
        }}
      >
        Select this folder
      </button>
    </div>
  </dialog>`;
}

/** @param {{ config: AppConfig | null, nameRef: any, promptRef: any }} props */
function NewRunForm({ config, nameRef, promptRef }) {
  const [source, setSource] = useState(/** @type {'folder' | 'upload'} */ ('folder'));
  const [folder, setFolder] = useState('');
  const [picking, setPicking] = useState(false);
  const [files, setFiles] = useState(/** @type {File[]} */ ([]));
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (config) {
      setFolder(localStorage.getItem(LAST_FOLDER_KEY) || config.defaultFolder);
    }
  }, [config]);

  /** @param {SubmitEvent} e */
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      /** @type {{ jobPrompt: string, name: string, uploadId?: string, folder?: string }} */
      const body = { jobPrompt: promptRef.current.value, name: nameRef.current.value };
      if (source === 'upload') {
        if (!files.length) {
          throw new Error('Select at least one PDF');
        }
        body.uploadId = await uploadFiles(files, setStatus);
      } else {
        body.folder = folder;
        localStorage.setItem(LAST_FOLDER_KEY, folder);
      }
      setStatus('Starting…');
      const meta = await api('/api/runs', { method: 'POST', body: JSON.stringify(body) });
      location.href = runUrl(meta.id);
    } catch (err) {
      setStatus('');
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return html`<form onSubmit=${submit}>
    <div style="margin-bottom:14px">
      <label for="name">Run name <span class="muted small">(optional)</span></label>
      <input type="text" id="name" ref=${nameRef} placeholder="e.g. Senior Backend Engineer – Q1 hiring" />
    </div>
    <div style="margin-bottom:14px">
      <label for="prompt">Position requirements</label>
      <textarea
        id="prompt"
        ref=${promptRef}
        required
        placeholder=${'We are hiring a Senior Backend Engineer...\nMust have:\n- 5+ years of experience with Python or Go\n- Experience designing distributed systems\nNice to have:\n- Kubernetes, AWS\n...'}
      ></textarea>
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
                value=${folder}
                onInput=${(/** @type {Event} */ e) => setFolder(/** @type {HTMLInputElement} */ (e.currentTarget).value)}
              />
              <button type="button" onClick=${() => setPicking(true)}>Browse…</button>
            </div>
            ${
              picking &&
              html`<${FolderPicker} start=${folder} onPick=${setFolder} onClose=${() => setPicking(false)} />`
            }`
        : html`<${Dropzone} onFiles=${setFiles} count=${files.length} />`
    }
    <div class="row" style="margin-top:16px">
      <button class="primary" type="submit" disabled=${busy}>▶ Start analysis</button>
      <span class="muted">${error ? html`<span style="color:var(--red)">${error}</span>` : status}</span>
    </div>
  </form>`;
}

/** @param {{ r: RunSummary }} props */
function RunStatus({ r }) {
  if (r.status === 'running') {
    return html`<span class="badge maybe">Running ${r.progress ? `${r.progress.done}/${r.progress.total}` : ''}</span>`;
  }
  if (r.status === 'review') {
    return html`<span class="badge maybe" title="Rubric is waiting for your approval">Review rubric</span>`;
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

/** @param {{ runs: RunSummary[] | null, cur: string | null, onDelete: (id: string) => void }} props */
function RunList({ runs, cur, onDelete }) {
  if (!runs) {
    return html`<div class="empty">Loading…</div>`;
  }
  if (!runs.length) {
    return html`<div class="empty">No analyses found.</div>`;
  }
  return html`<table>
    <thead>
      <tr>
        <th>Position</th>
        <th>Created</th>
        <th>Status</th>
        <th>Candidates</th>
        <th>Top candidates</th>
        <th></th>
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
                aria-label="Delete analysis"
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

function App() {
  const [config, setConfig] = useState(/** @type {AppConfig | null} */ (null));
  const [runs, setRuns] = useState(/** @type {RunSummary[] | null} */ (null));
  const nameRef = useRef(/** @type {HTMLInputElement | null} */ (null));
  const promptRef = useRef(/** @type {HTMLTextAreaElement | null} */ (null));
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const filtered = (runs || []).filter((r) => {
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
  }, []);

  /** @param {string} id */
  async function deleteRun(id) {
    if (
      !(await showConfirm('This cannot be undone.', {
        title: 'Delete this analysis?',
        confirmLabel: 'Delete',
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await api(`/api/runs/${id}`, { method: 'DELETE' });
      loadRuns();
    } catch (err) {
      showAlert(errorMessage(err));
    }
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
        <${NewRunForm} config=${config} nameRef=${nameRef} promptRef=${promptRef} />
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
        <${RunList} runs=${runs && visible} cur=${cursor.current()} onDelete=${deleteRun} />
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
