// Pomodoro: a focus timer in the right-hand inspector, with palette commands, a
// rebindable shortcut (Ctrl/Cmd+Alt+P) and a header button.
// Plain ES module, no build step. Strings come from locales/<code>.json; the Arabic
// pack shows how a view follows right-to-left interfaces through `host.i18n.dir`.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */
/** @typedef {import('@claudeweb/plugin-sdk').PluginView<'inspector.section'>} SectionView */
/** @typedef {import('@claudeweb/plugin-sdk').PluginView<'header.action'>} ActionView */

const FOCUS_MS = 25 * 60 * 1000;
const BREAK_MS = 5 * 60 * 1000;
const STORAGE_KEY = 'state';

/** @type {PluginHostApi | null} */
let host = null;
/** @type {{ phase: 'focus' | 'break', running: boolean, endsAt: number, remaining: number }} */
let state = { phase: 'focus', running: false, endsAt: 0, remaining: FOCUS_MS };
let ticker = null;
const sections = new Map();
const cleanups = [];

const t = (key, vars) => host?.i18n?.t(key, vars) ?? key;

export function remainingMs(current, now = Date.now()) {
  return current.running ? Math.max(0, current.endsAt - now) : current.remaining;
}

export function formatClock(ms) {
  const total = Math.ceil(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function save() {
  host?.storage.set(STORAGE_KEY, state);
}

function setState(next) {
  state = next;
  save();
  syncTicker();
  renderAll();
}

function toggle() {
  const now = Date.now();
  setState(state.running
    ? { ...state, running: false, remaining: remainingMs(state, now) }
    : { ...state, running: true, endsAt: now + state.remaining });
}

function reset() {
  setState({ phase: 'focus', running: false, endsAt: 0, remaining: FOCUS_MS });
}

function skip() {
  const phase = state.phase === 'focus' ? 'break' : 'focus';
  const length = phase === 'focus' ? FOCUS_MS : BREAK_MS;
  setState({ phase, running: state.running, endsAt: Date.now() + length, remaining: length });
}

function tick() {
  if (state.running && remainingMs(state) === 0) {
    host?.ui.notify(t(state.phase === 'focus' ? 'notify.focusDone' : 'notify.breakDone'), 'success');
    skip();
    return;
  }
  renderAll();
}

function syncTicker() {
  if (state.running && !ticker) ticker = setInterval(tick, 1000);
  if (!state.running && ticker) { clearInterval(ticker); ticker = null; }
}

function renderAll() {
  for (const render of sections.values()) render();
}

/** @param {PluginHostApi} api */
export function activate(api) {
  host = api;
  const stored = api.storage.get(STORAGE_KEY);
  if (stored && (stored.phase === 'focus' || stored.phase === 'break')) state = { ...state, ...stored };
  syncTicker();
  // Handlers for contributes.commands; the palette, the shortcut and the header button all end up here.
  cleanups.push(api.commands?.register('toggle', toggle) ?? (() => {}));
  cleanups.push(api.commands?.register('reset', reset) ?? (() => {}));
  cleanups.push(api.commands?.register('skip', skip) ?? (() => {}));
  // Re-render when the interface language (and possibly the text direction) changes.
  cleanups.push(api.onContextChange(renderAll));
}

export function deactivate() {
  while (cleanups.length) cleanups.pop()();
  if (ticker) clearInterval(ticker);
  ticker = null;
  sections.clear();
  host = null;
}

function button(label, onClick, primary = false) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.style.cssText = [
    'padding:4px 12px', 'border-radius:calc(var(--radius) - 4px)', 'cursor:pointer', 'font:inherit',
    primary
      ? 'border:1px solid hsl(var(--primary));background:hsl(var(--primary));color:hsl(var(--primary-foreground))'
      : 'border:1px solid hsl(var(--border));background:transparent;color:inherit',
  ].join(';');
  element.addEventListener('click', onClick);
  return element;
}

/** @type {SectionView} */
const timer = {
  mount(container) {
    const root = document.createElement('div');
    root.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:8px;padding:8px 4px;font:13px/1.4 system-ui,sans-serif';
    container.appendChild(root);
    const render = () => {
      root.dir = host?.i18n?.dir ?? 'ltr';
      const clock = document.createElement('div');
      clock.dir = 'ltr';
      clock.style.cssText = 'font:600 28px/1 ui-monospace,monospace;letter-spacing:.04em';
      clock.textContent = formatClock(remainingMs(state));
      const phase = document.createElement('div');
      phase.style.color = 'hsl(var(--muted-foreground))';
      phase.textContent = t(state.phase === 'focus' ? 'phase.focus' : 'phase.break');
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;gap:6px';
      actions.append(
        button(t(state.running ? 'action.pause' : 'action.start'), toggle, true),
        button(t('action.skip'), skip),
        button(t('action.reset'), reset),
      );
      root.replaceChildren(clock, phase, actions);
    };
    sections.set(container, render);
    render();
  },
  unmount(container) {
    sections.delete(container);
    container.replaceChildren();
  },
};

/** Header button: the host draws it from the manifest and calls run() on click. */
/** @type {ActionView} */
const toggleAction = {
  run() {
    toggle();
    host?.ui.notify(t(state.running ? 'notify.started' : 'notify.paused', { time: formatClock(remainingMs(state)) }), 'info');
  },
};

export const views = { timer, toggle: toggleAction };
