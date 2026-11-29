import { html, render, useEffect, useRef, useState } from './lib/html.js';
import { api, errorMessage, fmtDate, Header, scoreColor, runUrl } from './common.js';
import { useKeys, useRowCursor, focusInput } from './keys.js';

/** @typedef {import('../../src/types.js').AppConfig} AppConfig */
/** @typedef {import('../../src/types.js').RunSummary} RunSummary */

/** @param {{ onFiles: (files: File[]) => void, count: number }} props */
function Dropzone({ onFiles, count }) {
  const [over, setOver] = useState(false);
  const input = useRef(/** @type {HTMLInputElement | null} */ (null));
  /** @param {FileList | null | undefined} list */
  const pick = (list) => onFiles([...(list || [])].filter((f) => f.name.toLowerCase().endsWith('.pdf')));
  return html`
    <div
      class="dropzone ${over ? 'over' : ''}"
      onClick=${() => input.current?.click()}
      onDragOver=${(/** @type {DragEvent} */ e) => (e.preventDefault(), setOver(true))}
      onDragLeave=${() => setOver(false)}
      onDrop=${(/** @type {DragEvent} */ e) => {
        e.preventDefault();
        setOver(false);
        pick(e.dataTransfer?.files);
      }}
    >
      Drop PDF files here or click to choose
      <input
        type="file"
        ref=${input}
        accept="application/pdf"
        multiple
        hidden
        onChange=${(/** @type {Event} */ e) => pick(/** @type {HTMLInputElement} */ (e.currentTarget).files)}
      />
    </div>
    <div class="small muted" style="margin-top:6px">${count ? `${count} PDF file(s) selected` : ''}</div>
  `;
}

/** @param {{ config: AppConfig | null, nameRef: any, promptRef: any }} props */
function NewRunForm({ config, nameRef, promptRef }) {
  const [source, setSource] = useState(/** @type {'folder' | 'upload'} */ ('folder'));
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState(/** @type {File[]} */ ([]));
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (config) {
      setFolder(config.defaultFolder);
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
        const { uploadId } = await api('/api/uploads', { method: 'POST' });
        for (const [i, f] of files.entries()) {
          setStatus(`Uploading ${i + 1}/${files.length}…`);
          await api(`/api/uploads/${uploadId}/${encodeURIComponent(f.name)}`, { method: 'PUT', body: f });
        }
        body.uploadId = uploadId;
      } else {
        body.folder = folder;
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
        Server folder</label
      >
      <label class="check"
        ><input type="radio" name="source" checked=${source === 'upload'} onChange=${() => setSource('upload')} />
        Upload PDFs</label
      >
    </div>
    ${
      source === 'folder'
        ? html`<input
            type="text"
            value=${folder}
            onInput=${(/** @type {Event} */ e) => setFolder(/** @type {HTMLInputElement} */ (e.currentTarget).value)}
          />`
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

/** @param {{ runs: RunSummary[] | null, cur: string | null, onDelete: (id: string) => void }} props */
function RunList({ runs, cur, onDelete }) {
  if (!runs) {
    return html`<div class="empty">Loading…</div>`;
  }
  if (!runs.length) {
    return html`<div class="empty">No analyses yet.</div>`;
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
          html`<tr key=${r.id} data-id=${r.id} class=${cur === r.id ? 'kb-cur' : ''}>
            <td>
              <a href=${runUrl(r.id)}><b>${r.name || r.title || 'Untitled'}</b></a>
              ${r.name && r.title && html`<div class="small muted">${r.title}</div>`}
            </td>
            <td class="muted">${fmtDate(r.createdAt)}</td>
            <td><${RunStatus} r=${r} /></td>
            <td>${r.analyzed}/${r.total}</td>
            <td>
              ${r.top.map((t) => html`<span class="tag">${t.name} <b style=${{ color: scoreColor(t.score) }}>${Math.round(t.score)}</b></span>`)}
            </td>
            <td style="text-align:right">
              <button class="danger small" onClick=${() => onDelete(r.id)}>Delete</button>
            </td>
          </tr>`,
      )}
    </tbody>
  </table>`;
}

function App() {
  const [config, setConfig] = useState(/** @type {AppConfig | null} */ (null));
  const [runs, setRuns] = useState(/** @type {RunSummary[] | null} */ (null));
  const nameRef = useRef(/** @type {HTMLInputElement | null} */ (null));
  const promptRef = useRef(/** @type {HTMLTextAreaElement | null} */ (null));
  const cursor = useRowCursor((runs || []).map((r) => r.id));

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
    if (!confirm('Delete this analysis?')) {
      return;
    }
    try {
      await api(`/api/runs/${id}`, { method: 'DELETE' });
      loadRuns();
    } catch (err) {
      alert(errorMessage(err));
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
        <h2>Previous analyses</h2>
        <${RunList} runs=${runs} cur=${cursor.current()} onDelete=${deleteRun} />
      </section>
    </main>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById('app')));
