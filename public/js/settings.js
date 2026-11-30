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
 */

/** @type {FieldDef[]} */
const CONNECTION = [
  {
    name: 'endpoint',
    label: 'Endpoint',
    type: 'url',
    placeholder: 'https://my-resource.openai.azure.com',
    hint: 'Found in the Azure portal under your Azure OpenAI resource → Keys and Endpoint.',
  },
  { name: 'apiKey', label: 'API key', type: 'password' },
  {
    name: 'deployment',
    label: 'Deployment',
    placeholder: 'gpt-4o',
    hint: 'The name of the model deployment in Azure AI Foundry, not the model name.',
  },
  { name: 'apiVersion', label: 'API version', placeholder: '2024-10-21' },
];

/** @type {FieldDef[]} */
const ADVANCED = [
  {
    name: 'concurrency',
    label: 'Concurrency',
    type: 'number',
    hint: 'How many resumes are analyzed at the same time (1-64). Lower it if you hit rate limits.',
  },
  {
    name: 'tieMargin',
    label: 'Tie margin',
    type: 'number',
    step: '0.5',
    hint: 'Candidates whose scores are within this many points (0-10) are compared side by side by the AI to order them. Candidates rated No or disqualified are never moved.',
  },
  {
    name: 'presentationWeight',
    label: 'Presentation weight',
    type: 'number',
    step: '0.01',
    hint: 'Share of the score that comes from resume presentation (0-1).',
  },
  {
    name: 'priceInput',
    label: 'Input price per 1M tokens',
    type: 'number',
    step: 'any',
    placeholder: 'e.g. 2.50',
    hint: "Optional, in your billing currency. Used for cost estimates; see your deployment's pricing in Azure.",
  },
  {
    name: 'priceOutput',
    label: 'Output price per 1M tokens',
    type: 'number',
    step: 'any',
    placeholder: 'e.g. 10.00',
  },
];

// Settings that change the results of a run, as opposed to connection details or speed.
const SCORING = ['deployment', 'tieMargin', 'presentationWeight'];

function App() {
  const [saved, setSaved] = useState(/** @type {Settings | null} */ (null));
  const [values, setValues] = useState(/** @type {Record<string, string>} */ ({}));
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  /** @param {Settings} s */
  const load = (s) => {
    setSaved(s);
    setValues(s.values);
    setApiKey('');
  };
  useEffect(() => {
    api('/api/settings').then(load, (err) => setError(errorMessage(err)));
  }, []);

  useKeys([]);

  if (!saved) {
    return html`<${Header} crumbs=${[{ label: 'Settings' }]} />
      <main>${error ? html`<div class="error">${error}</div>` : html`<div class="empty">Loading…</div>`}</main>`;
  }

  const body = () => JSON.stringify({ ...values, apiKey });
  const scoringChanged = !SETUP && SCORING.some((k) => values[k] !== saved.values[k]);

  /** @param {'test' | 'save'} action */
  async function run(action) {
    setBusy(action);
    setError('');
    setMessage('');
    try {
      if (action === 'test') {
        await api('/api/settings/test', { method: 'POST', body: body() });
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
    } finally {
      setBusy('');
    }
  }

  /** @param {FieldDef} f */
  const field = (f) => {
    const locked = saved.locked.includes(f.name);
    const isKey = f.name === 'apiKey';
    /** @param {Event} e */
    const onInput = (e) => {
      const v = /** @type {HTMLInputElement} */ (e.currentTarget).value;
      if (isKey) {
        setApiKey(v);
      } else {
        setValues({ ...values, [f.name]: v });
      }
    };
    const keyPlaceholder = saved.hasKey
      ? `Saved${saved.keyHint ? ` (ends in ${saved.keyHint})` : ''}. Leave blank to keep it.`
      : '';
    return html`<div>
      <label for=${f.name}>${f.label}</label>
      <input
        id=${f.name}
        type=${f.type || 'text'}
        step=${f.step}
        value=${isKey ? apiKey : values[f.name] || ''}
        placeholder=${isKey ? keyPlaceholder : f.placeholder}
        disabled=${locked}
        required=${isKey ? !saved.hasKey : ['endpoint', 'deployment'].includes(f.name)}
        autocomplete="off"
        onInput=${onInput}
      />
      ${
        locked
          ? html`<div class="small muted hint">Set by an environment variable, so it can't be changed here.</div>`
          : f.hint && html`<div class="small muted hint">${f.hint}</div>`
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
                  ResumeSift uses your own Azure OpenAI resource to read and score resumes. Enter its connection details
                  below, test them, and save to get started. They are stored in the <code>.env</code> file next to the
                  app.
                </p>`
            : html`<h1>Settings</h1>
                <p class="muted">Stored in the <code>.env</code> file next to the app.</p>`
        }
        <form
          class="settings-form"
          onSubmit=${(/** @type {SubmitEvent} */ e) => {
            e.preventDefault();
            run('save');
          }}
        >
          <h2>Azure OpenAI connection</h2>
          ${CONNECTION.map(field)}
          <details open=${!SETUP}>
            <summary>Advanced</summary>
            <div class="settings-form">${ADVANCED.map(field)}</div>
          </details>
          ${
            !SETUP &&
            html`<div class=${scoringChanged ? 'notice' : 'small muted'}>
              Changes apply to new analyses only. Existing analyses keep the deployment, tie margin and presentation
              weight they were created with.
            </div>`
          }
          ${error && html`<div class="error">${error}</div>`} ${message && html`<div class="success">${message}</div>`}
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
