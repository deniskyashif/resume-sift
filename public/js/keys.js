const isTyping = (el) => el && (el.isContentEditable || el.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select'));

let bindings = [];
let hintBar;
let helpEl;
let pending = '';
let pendingTimer;

export function pageScroll(dir, amount = 0.5) {
  scrollBy({ top: dir * innerHeight * amount, behavior: 'smooth' });
}

function kbd(k) {
  return `<kbd>${k.replace(/</g, '&lt;')}</kbd>`;
}

function renderHints() {
  hintBar.innerHTML =
    bindings
      .filter((b) => b.hint)
      .map((b) => `<span>${kbd(b.label || b.keys)} ${b.desc}</span>`)
      .join('') + `<span>${kbd('?')} help</span>`;
}

function toggleHelp(show = helpEl.hidden) {
  helpEl.hidden = !show;
  if (show) {
    helpEl.innerHTML = `<div class="kb-help-box" role="dialog" aria-label="Keyboard shortcuts"><h2>Keyboard shortcuts</h2><table>${bindings
      .map((b) => `<tr><td>${kbd(b.label || b.keys)}</td><td>${b.desc}</td></tr>`)
      .join('')}<tr><td>${kbd('Esc')}</td><td>Leave input / close this help</td></tr><tr><td>${kbd('?')}</td><td>Toggle this help</td></tr></table></div>`;
  }
}

export function setKeys(list) {
  bindings = list;
  if (!hintBar) return;
  renderHints();
}

export function initKeys(list) {
  hintBar = document.createElement('div');
  hintBar.className = 'kb-hints';
  helpEl = document.createElement('div');
  helpEl.className = 'kb-help';
  helpEl.hidden = true;
  helpEl.addEventListener('click', (e) => e.target === helpEl && toggleHelp(false));
  document.body.append(hintBar, helpEl);
  setKeys(list);

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (!helpEl.hidden) return toggleHelp(false);
      if (isTyping(ev.target)) ev.target.blur();
      pending = '';
      return;
    }
    if (isTyping(ev.target) || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === 'Shift') return;
    if (ev.key === '?') {
      ev.preventDefault();
      return toggleHelp();
    }
    if (!helpEl.hidden) return;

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
  });
}

export function focusInput(el) {
  el.focus();
  el.select?.();
}

// Vi-style cursor over table rows. Rows are re-rendered, so the cursor is tracked by data-id.
export function rowCursor(selector) {
  let curId = null;
  const rows = () => [...document.querySelectorAll(selector)];
  const apply = (scroll) => {
    const all = rows();
    all.forEach((r) => r.classList.toggle('kb-cur', r.dataset.id === curId));
    if (scroll) all.find((r) => r.dataset.id === curId)?.scrollIntoView({ block: 'nearest' });
  };
  return {
    refresh: () => apply(false),
    move(delta) {
      const all = rows();
      if (!all.length) return;
      const i = all.findIndex((r) => r.dataset.id === curId);
      const n = i < 0 ? (delta > 0 ? 0 : all.length - 1) : Math.max(0, Math.min(all.length - 1, i + delta));
      curId = all[n].dataset.id;
      apply(true);
    },
    to(first) {
      const all = rows();
      if (!all.length) return;
      curId = all[first ? 0 : all.length - 1].dataset.id;
      apply(true);
    },
    current: () => rows().find((r) => r.dataset.id === curId),
  };
}
