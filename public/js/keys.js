// Vi-style keyboard shortcuts: a hint bar, a `?` help dialog and multi-key sequences such as `gg` and `dd`.
import { html, render, useEffect, useState } from './lib/html.js';

/**
 * @typedef {object} KeyBinding
 * @property {string} keys Key or key sequence (`ev.key` values concatenated).
 * @property {string} desc
 * @property {string} [label] Shown instead of `keys`.
 * @property {boolean} [hint] Show in the hint bar.
 * @property {(ev: KeyboardEvent) => void} run
 */

/** @type {KeyBinding[]} */
let bindings = [];
let helpOpen = false;
let pending = '';
/** @type {ReturnType<typeof setTimeout> | undefined} */
let pendingTimer;
/** @type {HTMLElement | null} */
let root = null;

/** @param {EventTarget | null} el */
const isTyping = (el) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select'));

/** @param {{ k: string }} props */
const Kbd = ({ k }) => html`<kbd>${k}</kbd>`;

function KeyUi() {
  return html`
    <div class="kb-hints">
      ${bindings.filter((b) => b.hint).map((b) => html`<span><${Kbd} k=${b.label || b.keys} /> ${b.desc}</span>`)}
      <span><${Kbd} k="?" /> help</span>
    </div>
    <div
      class="kb-help"
      hidden=${!helpOpen}
      onClick=${(/** @type {MouseEvent} */ e) => e.target === e.currentTarget && toggleHelp(false)}
    >
      ${
        helpOpen &&
        html`<div class="kb-help-box" role="dialog" aria-label="Keyboard shortcuts">
          <h2>Keyboard shortcuts</h2>
          <table>
            ${bindings.map(
              (b) =>
                html`<tr>
                  <td><${Kbd} k=${b.label || b.keys} /></td>
                  <td>${b.desc}</td>
                </tr>`,
            )}
            <tr>
              <td><${Kbd} k="Esc" /></td>
              <td>Leave input / close this help</td>
            </tr>
            <tr>
              <td><${Kbd} k="?" /></td>
              <td>Toggle this help</td>
            </tr>
          </table>
        </div>`
      }
    </div>
  `;
}

const draw = () => root && render(html`<${KeyUi} />`, root);

function toggleHelp(show = !helpOpen) {
  helpOpen = show;
  draw();
}

/** @param {KeyboardEvent} ev */
function onKeyDown(ev) {
  if (ev.key === 'Escape') {
    if (helpOpen) {
      return toggleHelp(false);
    }
    if (isTyping(ev.target)) {
      /** @type {HTMLElement} */ (ev.target).blur();
    }
    pending = '';
    return;
  }
  if (document.querySelector('dialog.modal[open]')) {
    return;
  }
  if (isTyping(ev.target) || ev.metaKey || ev.ctrlKey || ev.altKey || ev.key === 'Shift') {
    return;
  }
  if (ev.key === '?') {
    ev.preventDefault();
    return toggleHelp();
  }
  if (helpOpen) {
    return;
  }

  const seq = pending + ev.key;
  const exact = bindings.find((b) => b.keys === seq);
  const prefix = bindings.some((b) => b.keys.length > seq.length && b.keys.startsWith(seq));
  clearTimeout(pendingTimer);
  if (prefix) {
    pending = seq;
    pendingTimer = setTimeout(() => (pending = ''), 800);
    ev.preventDefault();
    return;
  }
  pending = '';
  const hit = exact || bindings.find((b) => b.keys === ev.key);
  if (hit) {
    ev.preventDefault();
    hit.run(ev);
  }
}

/**
 * Registers the page's shortcuts. Call on every render so the handlers see the latest state.
 * @param {KeyBinding[]} list
 */
export function useKeys(list) {
  bindings = [
    ...list,
    { keys: 'gs', desc: 'open settings', run: () => (location.href = '/settings') },
    { keys: 'gh', desc: 'open how it works', run: () => (location.href = '/how-it-works') },
  ];
  useEffect(() => {
    if (!root) {
      root = document.createElement('div');
      document.body.append(root);
      document.addEventListener('keydown', onKeyDown);
    }
    draw();
  });
}

/** @param {number} dir @param {number} [amount] Fraction of the viewport height. */
export function pageScroll(dir, amount = 0.5) {
  scrollBy({ top: dir * innerHeight * amount, behavior: 'smooth' });
}

/** @param {HTMLInputElement | HTMLTextAreaElement | null | undefined} el */
export function focusInput(el) {
  el?.focus();
  el?.select();
}

/**
 * Cursor over table rows, tracked by id so it survives re-renders. Rows mark themselves with
 * `data-id` and the `kb-cur` class when `cur === id`.
 * @param {string[]} ids Row ids in display order.
 */
export function useRowCursor(ids) {
  const [cur, setCur] = useState(/** @type {string | null} */ (null));
  const [scrollTick, setScrollTick] = useState(0);
  useEffect(() => {
    if (cur && scrollTick) {
      document.querySelector(`tr[data-id="${CSS.escape(cur)}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [cur, scrollTick]);
  /** @param {string} id */
  const go = (id) => {
    setCur(id);
    setScrollTick((n) => n + 1);
  };
  return {
    cur,
    /** @param {number} delta */
    move(delta) {
      if (!ids.length) {
        return;
      }
      const i = cur ? ids.indexOf(cur) : -1;
      go(ids[i < 0 ? (delta > 0 ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, i + delta))]);
    },
    /** @param {boolean} first */
    to(first) {
      if (ids.length) {
        go(ids[first ? 0 : ids.length - 1]);
      }
    },
    current: () => (cur && ids.includes(cur) ? cur : null),
  };
}
