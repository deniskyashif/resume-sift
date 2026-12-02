import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { describeConnectionError } from '../src/llm.js';

describe('describeConnectionError', () => {
  test('maps rejected keys', () => {
    for (const status of [401, 403]) {
      const r = describeConnectionError({ status, message: 'Access denied' });
      assert.match(r.error, /API key was rejected/);
      assert.equal(r.detail, 'Access denied');
    }
  });

  test('maps missing deployments', () => {
    assert.match(describeConnectionError({ status: 404, message: 'x' }).error, /Deployment not found/);
    assert.match(describeConnectionError({ code: 'DeploymentNotFound', message: 'x' }).error, /Deployment not found/);
  });

  test('uses provider-specific advice', () => {
    assert.match(describeConnectionError({ status: 404, message: 'x' }, 'openai').error, /Model not found/);
    assert.match(describeConnectionError({ status: 401, message: 'x' }, 'openai').error, /provider's dashboard/);
  });

  test('maps rate limits', () => {
    assert.match(describeConnectionError({ status: 429, message: 'x' }).error, /rate limiting/);
  });

  test('maps network failures', () => {
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }),
    });
    assert.match(describeConnectionError(err).error, /Couldn't reach the endpoint/);
    assert.match(describeConnectionError(new TypeError('Invalid URL')).error, /Couldn't reach/);
    assert.match(describeConnectionError({ message: 'connect ECONNREFUSED 127.0.0.1:443' }).error, /Couldn't reach/);
  });

  test('falls back to a generic message', () => {
    const r = describeConnectionError(new Error('boom'));
    assert.match(r.error, /connection test failed/);
    assert.equal(r.detail, 'boom');
  });
});
