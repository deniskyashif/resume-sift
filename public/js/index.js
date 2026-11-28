import { api, $, esc, fmtDate, header, scoreColor } from './common.js';

header();

const config = await api('/api/config');
$('#folder').value = config.defaultFolder;
if (!config.configured) {
  $('#config-warning').innerHTML = `<div class="error" style="margin-bottom:16px">Azure OpenAI is not configured. Copy <code>.env.example</code> to <code>.env</code>, fill in your endpoint, API key and deployment, then restart the server.</div>`;
}

let files = [];
document.querySelectorAll('input[name=source]').forEach((r) =>
  r.addEventListener('change', () => {
    const upload = $('input[name=source]:checked').value === 'upload';
    $('#src-upload').hidden = !upload;
    $('#src-folder').hidden = upload;
  }),
);
const dz = $('#dropzone');
const setFiles = (list) => {
  files = [...list].filter((f) => f.name.toLowerCase().endsWith('.pdf'));
  $('#file-list').textContent = files.length ? `${files.length} PDF file(s) selected` : '';
};
dz.addEventListener('click', () => $('#files').click());
$('#files').addEventListener('change', (e) => setFiles(e.target.files));
dz.addEventListener('dragover', (e) => (e.preventDefault(), dz.classList.add('over')));
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', (e) => {
  e.preventDefault();
  dz.classList.remove('over');
  setFiles(e.dataTransfer.files);
});

$('#new-run').addEventListener('submit', async (e) => {
  e.preventDefault();
  const status = $('#form-status');
  $('#start').disabled = true;
  try {
    const body = { jobPrompt: $('#prompt').value, name: $('#name').value };
    if ($('input[name=source]:checked').value === 'upload') {
      if (!files.length) throw new Error('Select at least one PDF');
      const { uploadId } = await api('/api/uploads', { method: 'POST' });
      let n = 0;
      for (const f of files) {
        status.textContent = `Uploading ${++n}/${files.length}…`;
        await api(`/api/uploads/${uploadId}/${encodeURIComponent(f.name)}`, { method: 'PUT', body: f });
      }
      body.uploadId = uploadId;
    } else {
      body.folder = $('#folder').value;
    }
    status.textContent = 'Starting…';
    const meta = await api('/api/runs', { method: 'POST', body: JSON.stringify(body) });
    location.href = `/run?id=${meta.id}`;
  } catch (err) {
    status.innerHTML = `<span style="color:var(--red)">${esc(err.message)}</span>`;
    $('#start').disabled = false;
  }
});

async function loadRuns() {
  const runs = await api('/api/runs');
  if (!runs.length) {
    $('#runs').innerHTML = '<div class="empty">No analyses yet.</div>';
    return;
  }
  $('#runs').innerHTML = `<table><thead><tr><th>Position</th><th>Created</th><th>Status</th><th>Candidates</th><th>Top candidates</th><th></th></tr></thead><tbody>${runs
    .map(
      (r) => `<tr>
        <td><a href="/run?id=${r.id}"><b>${esc(r.name || r.title || 'Untitled')}</b></a>${r.name && r.title ? `<div class="small muted">${esc(r.title)}</div>` : ''}</td>
        <td class="muted">${fmtDate(r.createdAt)}</td>
        <td>${r.status === 'running' ? `<span class="badge maybe">Running ${r.progress ? `${r.progress.done}/${r.progress.total}` : ''}</span>` : r.status === 'stopped' ? `<span class="badge maybe" title="${r.interrupted ? 'Interrupted by server restart' : 'Stopped'}">Stopped ${r.analyzed}/${r.total}</span>` : r.status === 'error' ? `<span class="badge no" title="${esc(r.error)}">Error</span>` : '<span class="badge strong_yes">Done</span>'}</td>
        <td>${r.analyzed}/${r.total}</td>
        <td>${r.top.map((t) => `<span class="tag">${esc(t.name)} <b style="color:${scoreColor(t.score)}">${Math.round(t.score)}</b></span>`).join('')}</td>
        <td style="text-align:right"><button class="danger small" data-del="${r.id}">Delete</button></td>
      </tr>`,
    )
    .join('')}</tbody></table>`;
  document.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Delete this analysis?')) return;
      try {
        await api(`/api/runs/${b.dataset.del}`, { method: 'DELETE' });
        loadRuns();
      } catch (err) {
        alert(err.message);
      }
    }),
  );
}
loadRuns();
