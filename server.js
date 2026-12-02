import { IS_COMPILED, DATA_DIR, ENV_FILE } from './src/env.js';
import { createAdaptorServer } from '@hono/node-server';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { markInterruptedRuns } from './src/pipeline.js';
import { app } from './src/server/app.js';
import { isConfigured, providerName, PROVIDER_LABELS } from './src/llm.js';

const PORT = Number(process.env.PORT || 3000);
const server = /** @type {import('node:http').Server} */ (createAdaptorServer({ fetch: app.fetch }));

/** @param {string} url */
function openBrowser(url) {
  if (process.env.NO_BROWSER) {
    return;
  }
  /** @type {[string, string[]]} */
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true })
      .on('error', () => {})
      .unref();
  } catch {
    // opening the browser is best-effort
  }
}

/**
 * Listens on `port`, moving to the next one while it is taken.
 * @param {number} port
 * @param {number} [attemptsLeft]
 */
function listen(port, attemptsLeft = 20) {
  /** @param {NodeJS.ErrnoException} err */
  const onError = (err) => {
    server.off('listening', onListening);
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      return listen(port + 1, attemptsLeft - 1);
    }
    fatal(err);
  };
  const onListening = () => {
    server.off('error', onError);
    const url = `http://localhost:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    console.log(`ResumeSift running at ${url}`);
    console.log(`Data folder: ${DATA_DIR}`);
    if (!isConfigured()) {
      console.warn(
        `${PROVIDER_LABELS[providerName()]} is not configured yet. Open ${url}/settings or edit ${ENV_FILE}.`,
      );
    }
    if (IS_COMPILED) {
      openBrowser(url);
    }
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, '127.0.0.1');
}

// Keep the console window open so users who double-clicked the executable can read the error.
/** @param {unknown} err */
function fatal(err) {
  console.error(`\nFatal error: ${err instanceof Error ? err.message : err}`);
  if (IS_COMPILED && process.stdin.isTTY) {
    console.error('Press Enter to exit.');
    process.stdin.once('data', () => process.exit(1));
  } else {
    process.exit(1);
  }
}

try {
  await markInterruptedRuns();
  listen(PORT);
} catch (err) {
  fatal(err);
}
