import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** @type {typeof import('../src/env.js')} */
let env;
/** @type {typeof import('../src/settings.js')} */
let settings;

before(async () => {
  // env.js creates and reads .env on import, so point it at a scratch directory first.
  const dir = await mkdtemp(path.join(tmpdir(), 'resumesift-test-'));
  await writeFile(path.join(dir, '.env'), '');
  process.env.DATA_DIR = dir;
  process.env.ENV_FILE = path.join(dir, '.env');
  // Variables inherited from the shell (e.g. loaded from .env by Bun) would lock settings.
  for (const key of Object.keys(process.env)) {
    if (/^(AZURE_OPENAI_|OPENAI_|LLM_PROVIDER$|CONCURRENCY$|TIE_MARGIN$|PRESENTATION_WEIGHT$|PRICE_)/.test(key)) {
      delete process.env[key];
    }
  }
  env = await import('../src/env.js');
  settings = await import('../src/settings.js');
});

describe('applyEnvUpdates', () => {
  test('replaces values and keeps comments, other keys and order', () => {
    const text = '# Azure\nAZURE_OPENAI_ENDPOINT=https://old\nAZURE_OPENAI_API_KEY=\n\n# Optional\nPORT=3000\n';
    const out = env.applyEnvUpdates(text, { AZURE_OPENAI_API_KEY: 'secret', AZURE_OPENAI_ENDPOINT: 'https://new' });
    assert.equal(
      out,
      '# Azure\nAZURE_OPENAI_ENDPOINT=https://new\nAZURE_OPENAI_API_KEY=secret\n\n# Optional\nPORT=3000\n',
    );
  });

  test('appends missing keys', () => {
    assert.equal(env.applyEnvUpdates('PORT=3000\n\n', { TIE_MARGIN: '4' }), 'PORT=3000\nTIE_MARGIN=4\n');
  });

  test('leaves commented-out keys alone', () => {
    assert.equal(env.applyEnvUpdates('# CONCURRENCY=4\n', { CONCURRENCY: '8' }), '# CONCURRENCY=4\nCONCURRENCY=8\n');
  });

  test('keeps export prefixes and CRLF line endings', () => {
    assert.equal(env.applyEnvUpdates('export A=1\r\nB=2\r\n', { A: '3' }), 'export A=3\r\nB=2\r\n');
  });

  test('quotes values that would not parse back as written', () => {
    const out = env.applyEnvUpdates('', { A: 'has space', B: 'x#y' });
    assert.deepEqual(env.parseEnv(out), { A: 'has space', B: 'x#y' });
  });
});

describe('validateSettings', () => {
  const valid = {
    endpoint: 'https://r.openai.azure.com',
    apiKey: '',
    deployment: 'gpt-4o',
    apiVersion: '',
    concurrency: '4',
    tieMargin: '4',
    presentationWeight: '0.2',
  };

  test('maps settings to env keys, keeping the saved key when blank and filling defaults', () => {
    assert.deepEqual(settings.validateSettings(valid), {
      AZURE_OPENAI_ENDPOINT: 'https://r.openai.azure.com',
      AZURE_OPENAI_DEPLOYMENT: 'gpt-4o',
      AZURE_OPENAI_API_VERSION: settings.DEFAULT_API_VERSION,
      CONCURRENCY: '4',
      TIE_MARGIN: '4',
      PRESENTATION_WEIGHT: '0.2',
    });
  });

  test('clears optional settings without a default, such as prices', () => {
    const out = settings.validateSettings({ priceInput: '2.5', priceOutput: '' });
    assert.deepEqual(out, { PRICE_INPUT_PER_1M: '2.5', PRICE_OUTPUT_PER_1M: '' });
  });

  test('rejects invalid values', () => {
    assert.throws(() => settings.validateSettings({ ...valid, endpoint: 'not a url' }), /URL/);
    assert.throws(() => settings.validateSettings({ ...valid, endpoint: 'http://r.openai.azure.com' }), /https/);
    assert.throws(() => settings.validateSettings({ ...valid, deployment: ' ' }), /required/);
    assert.throws(() => settings.validateSettings({ ...valid, concurrency: '2.5' }), /whole number/);
    assert.throws(() => settings.validateSettings({ ...valid, presentationWeight: '2' }), /between 0 and 1/);
    assert.throws(() => settings.validateSettings({ ...valid, apiKey: 'a\nb' }), /invalid characters/);
  });

  test('saves only the selected provider and allows local http servers', () => {
    const out = settings.validateSettings({
      ...valid,
      provider: 'openai',
      baseUrl: 'http://localhost:11434/v1',
      openaiApiKey: '',
      model: 'llama3.1',
    });
    assert.equal(out.LLM_PROVIDER, 'openai');
    assert.equal(out.OPENAI_BASE_URL, 'http://localhost:11434/v1');
    assert.equal(out.OPENAI_MODEL, 'llama3.1');
    assert.equal(out.AZURE_OPENAI_ENDPOINT, undefined);
    assert.equal(out.OPENAI_API_KEY, undefined);
  });

  test('rejects invalid provider settings', () => {
    assert.throws(() => settings.validateSettings({ provider: 'anthropic' }), /one of/);
    assert.throws(() => settings.validateSettings({ provider: 'openai', model: '' }), /required/);
    assert.throws(
      () => settings.validateSettings({ provider: 'openai', model: 'm', baseUrl: 'http://example.com/v1' }),
      /https/,
    );
  });
});
