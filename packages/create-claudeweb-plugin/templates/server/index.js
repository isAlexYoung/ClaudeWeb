// __DISPLAY_NAME__: settings panel that calls its backend through host.rpc (plugin API v3).

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */

/**
 * @param {HTMLElement} container
 * @param {PluginHostApi} host
 */
export function mountSettings(container, host) {
  const root = document.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;gap:12px;padding:16px;font:14px/1.5 system-ui,sans-serif';

  const list = document.createElement('ul');
  list.style.cssText = 'margin:0;padding-inline-start:18px';
  const message = document.createElement('p');
  message.style.cssText = 'margin:0;opacity:.75';

  const form = document.createElement('form');
  form.style.cssText = 'display:flex;gap:8px';
  const input = document.createElement('input');
  input.placeholder = 'Write a note';
  input.style.cssText = 'flex:1;padding:6px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit';
  const add = document.createElement('button');
  add.type = 'submit';
  add.textContent = 'Add';
  add.style.cssText = 'padding:6px 12px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer';
  form.append(input, add);

  const show = (notes) => {
    list.replaceChildren(...notes.map((note) => {
      const item = document.createElement('li');
      item.textContent = note.text;
      return item;
    }));
    message.textContent = notes.length ? '' : 'No notes yet. They are kept on the server and shared by all your devices.';
  };

  const fail = (error) => {
    message.textContent = error && error.status === 403
      ? 'Grant "storage:server" in Settings > Extensions > Details, then reopen this panel.'
      : `Error: ${error instanceof Error ? error.message : String(error)}`;
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    add.disabled = true;
    try {
      const result = await host.rpc('POST', '/notes', { text });
      input.value = '';
      show(result.notes);
    } catch (error) {
      fail(error);
    } finally {
      add.disabled = false;
    }
  });

  root.append(list, message, form);
  container.appendChild(root);

  host.rpc('GET', '/notes').then((result) => show(result.notes), fail);
  // Notes added from another device arrive as storage changes.
  host.storage.server?.onChange((change) => {
    if (change.key === 'notes') host.rpc('GET', '/notes').then((result) => show(result.notes), fail);
  });
}

export function unmountSettings(container) {
  container.replaceChildren();
}
