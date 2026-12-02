import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { connection, missingFields, schemaError } from '../src/llm.js';
import { evaluationSchema } from '../src/schemas.js';

describe('connection', () => {
  test('defaults to Azure and ignores the template placeholder', () => {
    const c = connection({
      AZURE_OPENAI_ENDPOINT: 'https://<your-resource>.openai.azure.com',
      AZURE_OPENAI_API_KEY: 'k',
      AZURE_OPENAI_DEPLOYMENT: 'gpt-4o',
    });
    assert.equal(c.provider, 'azure');
    assert.deepEqual(missingFields(c), ['endpoint']);
  });

  test('a local OpenAI-compatible server needs no API key', () => {
    const c = connection({
      LLM_PROVIDER: 'openai',
      OPENAI_BASE_URL: 'http://localhost:11434/v1',
      OPENAI_MODEL: 'llama3.1',
    });
    assert.deepEqual(missingFields(c), []);
    assert.deepEqual(missingFields({ ...c, endpoint: '' }), ['API key']);
  });
});

describe('schemaError', () => {
  const evaluation = {
    criteria: [{ id: 'm1', status: 'met', source: 'resume', evidence: 'e', comment: 'c' }],
    dealbreakers: [],
    strengths: [],
    weaknesses: [],
    fit_summary: '',
    brief: '',
    recommendation: 'yes',
    interview_questions: [],
  };

  test('accepts a matching response', () => {
    assert.equal(schemaError(evaluation, evaluationSchema), '');
  });

  test('reports missing fields, wrong types and unknown enum values', () => {
    const { brief, ...missing } = evaluation;
    assert.match(schemaError(missing, evaluationSchema), /brief is missing/);
    assert.match(schemaError({ ...evaluation, strengths: 'x' }, evaluationSchema), /strengths must be an array/);
    const badStatus = { ...evaluation, criteria: [{ ...evaluation.criteria[0], status: 'maybe' }] };
    assert.match(schemaError(badStatus, evaluationSchema), /criteria\[0\]\.status must be one of/);
  });
});
