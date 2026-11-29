import { HTTPException } from 'hono/http-exception';

/**
 * Throws an HTTP error that the app's error handler turns into `{ error }` JSON.
 * @param {import('hono/utils/http-status').ContentfulStatusCode} status
 * @param {string} message
 * @returns {never}
 */
export function fail(status, message) {
  throw new HTTPException(status, { message });
}

/** @param {unknown} err */
export const errorMessage = (err) => String((err instanceof Error && err.message) || err);

/**
 * Runs a pipeline action and maps its failures (invalid state transitions) to the given status.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {import('hono/utils/http-status').ContentfulStatusCode} [status]
 * @returns {Promise<T>}
 */
export async function orFail(fn, status = 409) {
  try {
    return await fn();
  } catch (err) {
    fail(status, errorMessage(err));
  }
}

const SAFE_ID = /^[\w-]+$/;

/**
 * Validates an id used as a directory name.
 * @param {string} id
 * @param {string} [what]
 */
export function safeId(id, what = 'id') {
  if (!SAFE_ID.test(id)) {
    fail(400, `Bad ${what}`);
  }
  return id;
}

/**
 * Parses a JSON request body, rejecting malformed input with 400.
 * @param {import('hono').Context} c
 * @returns {Promise<any>}
 */
export async function jsonBody(c) {
  const text = await c.req.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    fail(400, 'Invalid JSON body');
  }
}
