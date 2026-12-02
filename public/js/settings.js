import { html, render, useEffect, useState } from './lib/html.js';
import { api, errorMessage, Header, qs } from './common.js';
import { useKeys } from './keys.js';

/** @typedef {import('../../src/types.js').Settings} Settings */

const SETUP = qs('setup') === '1';

/**
 * @typedef {object} FieldDef
 * @property {string} name
 * @property {string} label
 * @property {string} [type]
 * @property {string} [placeholder]
 * @property {string} [hint]
 * @property {string} [step]
 * @property {number} [min]
 * @property {number} [max]
 * @property {boolean} [integer]
 * @property {string} [provider] Only shown when this provider is selected.
 */

const PROVIDERS = [
  { value: 'azure', label: 'Azure OpenAI' },
  { value: 'openai', label: 'OpenAI or compatible (OpenRouter, Ollama, LM Studio, …)' },
];

/** @type {FieldDef[]} */
const CONNECTION = [
  {
    name: 'endpoint',
    label: 'Endpoint',
    type: 'url',
    placeholder: 'https://my-resource.openai.azure.com',
    hint: 'Found in the Azure portal under your Azure OpenAI resource → Keys and Endpoint.',
    provider: 'azure',
  },
  { name: 'apiKey', label: 'API key', type: 'password', provider: 'azure' },
  {
    name: 'deployment',
    label: 'Deployment',
    placeholder: 'gpt-4o',
    hint: 'The name of the model deployment in Azure AI Foundry, not the model name.',
    provider: 'azure',
  },
  { name: 'apiVersion', label: 'API version', placeholder: '2024-10-21', provider: 'azure' },
  {
    name: 'baseUrl',
    label: 'Base URL',
    type: 'url',
    placeholder: 'https://api.openai.com/v1',
    hint: 'Leave empty for OpenAI. For other servers, e.g. http://localhost:11434/v1 (Ollama), http://localhost:1234/v1 (LM Studio) or https://openrouter.ai/api/v1.',
    provider: 'openai',
  },
  {
    name: 'openaiApiKey',
    label: 'API key',
    type: 'password',
    hint: 'Required for OpenAI and hosted services. Local servers usually need none.',
    provider: 'openai',
  },
  {
    name: 'model',
    label: 'Model',
    placeholder: 'gpt-4o',
    hint: 'Pick a model that supports JSON output, and images if you have scanned resumes.',
    provider: 'openai',
  },
];

/** Settings whose value is an API key, which is never sent back to the browser. */
const SECRETS = ['apiKey', 'openaiApiKey'];

/** @type {FieldDef[]} */
const ADVANCED = [
  {
    name: 'concurrency',
    label: 'Concurrency',
    type: 'number',
    step: '1',
    min: 1,
    max: 64,
    integer: true,
    hint: 'How many resumes are analyzed at the same time (1-64). Lower it if you hit rate limits.',
  },
  {
    name: 'tieMargin',
    label: 'Tie margin',
    type: 'number',
    step: '0.5',
    min: 0,
    max: 10,
    hint: 'Candidates whose scores are within this many points (0-10) are compared side by side by the AI to order them. Candidates rated No or disqualified are never moved.',
  },
  {
    name: 'presentationWeight',
    label: 'Presentation weight',
    type: 'number',
    step: '0.01',
    min: 0,
    max: 1,
    hint: 'Share of the score that comes from resume presentation (0-1).',
  },
  {
    name: 'priceInput',
    label: 'Input price per 1M tokens',
    type: 'number',
    step: 'any',
    min: 0,
    placeholder: 'e.g. 2.50',
    hint: "Optional, in your billing currency. Used for cost estimates; see your provider's pricing for the model.",
  },
  {
    name: 'priceOutput',
    label: 'Output price per 1M tokens',
    type: 'number',
    step: 'any',
    min: 0,
    placeholder: 'e.g. 10.00',
  },
];

// Settings that change the results of a run, as opposed to connection details or speed.
const SCORING = ['provider', 'deployment', 'model', 'tieMargin', 'presentationWeight'];

/**
 * Returns a message describing why a field value is invalid, or '' when it is fine.
 * @param {FieldDef} f
 * @param {string} value
 * @param {boolean} required
 */
function fieldError(f, value, required) {
  const v = value.trim();
  if (!v) {
    return required ? `${f.label} is required.` : '';
  }
  if (f.type === 'url') {
    try {
      new URL(v);
    } catch {
      return 'Enter a full URL starting with https://.';
    }
  }
  if (f.type === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n)) {
      return 'Enter a number.';
    }
    if (f.integer && !Number.isInteger(n)) {
      return 'Enter a whole number.';
    }
    if (f.min !== undefined && n < f.min) {
      return f.max !== undefined ? `Enter a value from ${f.min} to ${f.max}.` : `Enter ${f.min} or more.`;
    }
    if (f.max !== undefined && n > f.max) {
      return `Enter a value from ${f.min ?? '-∞'} to ${f.max}.`;
    }
  }
  return '';
}

/**
 * Posts connection details to the test route, keeping the raw error text that `api()` would drop.
 * @param {string} body
 */
async function testConnection(body) {
  const res = await fetch('/api/settings/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  if (res.ok) {
    return;
  }
  const data = await res.json().catch(() => ({}));
  throw Object.assign(new Error(data.error || res.statusText), { detail: data.detail || '' });
}

function App() {
  const [saved, setSaved] = useState(/** @type {Settings | null} */ (null));
  const [values, setValues] = useState(/** @type {Record<string, string>} */ ({}));
  const [secrets, setSecrets] = useState(/** @type {Record<string, string>} */ ({}));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [detail, setDetail] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [message, setMessage] = useState('');

  /** @param {Settings} s */
  const load = (s) => {
    setSaved(s);
    setValues(s.values);
    setSecrets({});
  };
  useEffect(() => {
    api('/api/settings').then(load, (err) => setError(errorMessage(err)));
  }, []);

  useKeys([]);

  if (!saved) {
    return html`<${Header} crumbs=${[{ label: 'Settings' }]} />
      <main>${error ? html`<div class="error">${error}</div>` : html`<div class="empty">Loading…</div>`}</main>`;
  }

  const provider = values.provider || 'azure';
  const connection = CONNECTION.filter((f) => f.provider === provider);
  const body = () => JSON.stringify({ ...values, ...secrets });
  /** @param {FieldDef} f */
  const valueOf = (f) => (SECRETS.includes(f.name) ? secrets[f.name] || '' : values[f.name] || '');
  /** @param {FieldDef} f */
  const isRequired = (f) =>
    f.name === 'apiKey' ? !saved.keys.apiKey?.hasKey : ['endpoint', 'deployment', 'model'].includes(f.name);
  /** @param {FieldDef} f */
  const errorFor = (f) => (saved.locked.includes(f.name) ? '' : fieldError(f, valueOf(f), isRequired(f) && submitted));
  const invalid = [...connection, ...ADVANCED].some(
    (f) => fieldError(f, valueOf(f), isRequired(f)) && !saved.locked.includes(f.name),
  );
  const scoringChanged = !SETUP && SCORING.some((k) => values[k] !== saved.values[k]);

  /** @param {'test' | 'save'} action */
  async function run(action) {
    setSubmitted(true);
    setError('');
    setDetail('');
    setMessage('');
    if (invalid) {
      setError('Fix the highlighted fields first.');
      return;
    }
    setBusy(action);
    try {
      if (action === 'test') {
        await testConnection(body());
        setMessage('Connection works.');
      } else {
        load(await api('/api/settings', { method: 'PUT', body: body() }));
        if (SETUP) {
          location.href = '/';
        } else {
          setMessage('Settings saved.');
        }
      }
    } catch (err) {
      setError(errorMessage(err));
      setDetail(/** @type {any} */ (err)?.detail || '');
    } finally {
      setBusy('');
    }
  }

  /** @param {FieldDef} f */
  const field = (f) => {
    const locked = saved.locked.includes(f.name);
    const isKey = SECRETS.includes(f.name);
    /** @param {Event} e */
    const onInput = (e) => {
      const v = /** @type {HTMLInputElement} */ (e.currentTarget).value;
      if (isKey) {
        setSecrets({ ...secrets, [f.name]: v });
      } else {
        setValues({ ...values, [f.name]: v });
      }
    };
    const savedKey = saved.keys[f.name];
    const keyPlaceholder = savedKey?.hasKey
      ? `Saved${savedKey.keyHint ? ` (ends in ${savedKey.keyHint})` : ''}. Leave blank to keep it.`
      : '';
    const err = errorFor(f);
    const hintId = `${f.name}-hint`;
    const errId = `${f.name}-error`;
    const hasHint = locked || !!f.hint;
    const describedBy = [err && errId, hasHint && hintId].filter(Boolean).join(' ') || undefined;
    const input = html`<input
      id=${f.name}
      type=${isKey && showKey ? 'text' : f.type || 'text'}
      step=${f.step}
      min=${f.min}
      max=${f.max}
      value=${valueOf(f)}
      placeholder=${isKey ? keyPlaceholder : f.placeholder}
      disabled=${locked}
      required=${isRequired(f)}
      aria-invalid=${err ? 'true' : undefined}
      aria-describedby=${describedBy}
      autocomplete="off"
      spellcheck=${isKey ? false : undefined}
      onInput=${onInput}
    />`;
    return html`<div>
      <label for=${f.name}>${f.label}</label>
      ${
        isKey
          ? html`<div class="input-with-button">
              ${input}
              <button
                type="button"
                aria-pressed=${showKey}
                aria-label=${showKey ? 'Hide API key' : 'Show API key'}
                onClick=${() => setShowKey(!showKey)}
              >
                ${showKey ? 'Hide' : 'Show'}
              </button>
            </div>`
          : input
      }
      ${err && html`<div id=${errId} class="small field-error">${err}</div>`}
      ${
        locked
          ? html`<div id=${hintId} class="small muted hint">
              Set by an environment variable, so it can't be changed here.
            </div>`
          : f.hint && html`<div id=${hintId} class="small muted hint">${f.hint}</div>`
      }
    </div>`;
  };
  return html`
    <${Header} crumbs=${[{ label: SETUP ? 'Setup' : 'Settings' }]} />
    <main>
      <section class="panel">
        ${
          SETUP
            ? html`<h1>Welcome to ResumeSift</h1>
                <p class="muted">
                  ResumeSift uses an AI model you choose to read and score resumes: Azure OpenAI, OpenAI, or any
                  OpenAI-compatible service or local server. Enter its connection details below, test them, and save to
                  get started. They are stored in the <code>.env</code> file next to the app.
                </p>`
            : html`<h1>Settings</h1>
                <p class="muted">Stored in the <code>.env</code> file next to the app.</p>`
        }
        <form
          class="settings-form"
          novalidate
          onSubmit=${(/** @type {SubmitEvent} */ e) => {
            e.preventDefault();
            run('save');
          }}
        >
          <h2>Model connection</h2>
          <div>
            <label for="provider">Provider</label>
            <select
              id="provider"
              value=${provider}
              disabled=${saved.locked.includes('provider')}
              aria-describedby="provider-hint"
              onChange=${(/** @type {Event} */ e) => {
                setValues({ ...values, provider: /** @type {HTMLSelectElement} */ (e.currentTarget).value });
                setMessage('');
                setError('');
                setDetail('');
              }}
            >
              ${PROVIDERS.map((p) => html`<option value=${p.value}>${p.label}</option>`)}
            </select>
            <div id="provider-hint" class="small muted hint">
              ${
                saved.locked.includes('provider')
                  ? "Set by an environment variable, so it can't be changed here."
                  : 'Each provider keeps its own details, so you can switch back without re-entering them.'
              }
            </div>
          </div>
          ${connection.map(field)}
          <details>
            <summary>Advanced</summary>
            <div class="settings-form">${ADVANCED.map(field)}</div>
          </details>
          ${
            !SETUP &&
            html`<div class=${scoringChanged ? 'notice' : 'small muted'}>
              Changes apply to new analyses only. Existing analyses keep the provider, model, tie margin and
              presentation weight they were created with.
            </div>`
          }
          <div role="status" aria-live="polite">
            ${
              error &&
              html`<div class="error">
                ${error}
                ${
                  detail &&
                  html`<details>
                    <summary>Details</summary>
                    <pre class="error-detail">${detail}</pre>
                  </details>`
                }
              </div>`
            }
            ${message && html`<div class="success">${message}</div>`}
          </div>
          <div class="row">
            <button type="button" disabled=${!!busy} onClick=${() => run('test')}>
              ${busy === 'test' ? 'Testing…' : 'Test connection'}
            </button>
            <button class="primary" type="submit" disabled=${!!busy}>
              ${busy === 'save' ? 'Saving…' : SETUP ? 'Save and continue' : 'Save'}
            </button>
            ${!SETUP && html`<a href="/" class="muted">Back</a>`}
          </div>
        </form>
      </section>
    </main>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById('app')));
