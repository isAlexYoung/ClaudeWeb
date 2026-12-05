// __DISPLAY_NAME__: a ClaudeWeb plugin (plugin API v3).
// Plain ES module, no build step. ClaudeWeb imports this file and calls the exported lifecycle functions.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */

const KEY = 'finished-turns';

/** @type {PluginHostApi | null} */
let host = null;
let count = 0;
let revision = 0;
const badges = new Set();
const cleanups = [];

function render() {
  for (const badge of badges) badge.textContent = `${count} turn${count === 1 ? '' : 's'}`;
}

/** Reads the count from server storage when granted, otherwise from this browser. */
async function load() {
  if (!host) return;
  if (host.storage.server) {
    const entry = await host.storage.server.get(KEY);
    count = typeof entry.value === 'number' ? entry.value : 0;
    revision = entry.revision;
  } else {
    count = host.storage.get(KEY) ?? 0;
  }
  render();
}

/** Writes `next`, retrying on a conflict with another device. */
async function write(compute) {
  if (!host) return;
  if (!host.storage.server) {
    count = compute(count);
    host.storage.set(KEY, count);
    render();
    return;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const next = compute(count);
    try {
      const result = await host.storage.server.set(KEY, next, { ifRevision: revision });
      count = next;
      revision = result.revision;
      render();
      return;
    } catch (error) {
      if (error && error.code === 'PLUGIN_STORAGE_CONFLICT') {
        await load(); // another device wrote first: take its value and try again
        continue;
      }
      host.log?.('error', `Saving the count failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
  }
}

/** @param {PluginHostApi} api */
export async function activate(api) {
  host = api;
  await load();
  cleanups.push(host.events.on('chat:turn-finished', () => { void write((value) => value + 1); }));
  if (host.storage.server) {
    cleanups.push(host.storage.server.onChange((change) => {
      if (change.key === KEY && change.revision !== revision) void load();
    }));
  }
  host.log?.('info', `Activated with ${count} finished turn(s)`);
}

export function deactivate() {
  while (cleanups.length) cleanups.pop()();
  badges.clear();
  host = null;
}

/** Overlay slot: a small badge in the bottom corner. */
export function mountLayer(_slot, container) {
  const badge = document.createElement('div');
  badge.style.cssText = [
    'position:absolute', 'inset-inline-end:16px', 'bottom:96px', 'padding:4px 10px', 'border-radius:999px',
    'font:500 12px/1.4 system-ui,sans-serif', 'background:rgba(0,0,0,.55)', 'color:#fff', 'backdrop-filter:blur(6px)',
  ].join(';');
  container.appendChild(badge);
  badges.add(badge);
  render();
}

export function unmountLayer(_slot, container) {
  for (const badge of [...badges]) {
    if (container.contains(badge)) badges.delete(badge);
  }
  container.replaceChildren();
}

/** Settings slot: shown in the panel opened from Settings > Extensions. */
export function mountSettings(container, api) {
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'display:flex;flex-direction:column;gap:12px;padding:16px;font:14px/1.5 system-ui,sans-serif';

  const status = document.createElement('p');
  status.textContent = api.storage.server
    ? 'The count is stored on the server and shared by all your devices.'
    : 'Grant "storage:server" in Settings > Extensions > Details to share the count across devices. Until then it stays in this browser.';

  const value = document.createElement('strong');
  badges.add(value);

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = 'Reset';
  reset.style.cssText = 'align-self:flex-start;padding:6px 12px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer';
  reset.addEventListener('click', () => { void write(() => 0); });

  wrapper.append(value, status, reset);
  container.appendChild(wrapper);
  render();
}

export function unmountSettings(container) {
  for (const badge of [...badges]) {
    if (container.contains(badge)) badges.delete(badge);
  }
  container.replaceChildren();
}
