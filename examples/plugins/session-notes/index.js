// Session notes, the page half. Claude writes the notes through the plugin's tools
// (server.cjs); this section shows them for the open conversation and offers two
// actions that act as the user:
//   - Recap: sends the notes to this conversation (`host.chat.send`, chat:write).
//   - New chat with notes: starts a conversation in the same project (`host.chat.create`).
// The notes live in the plugin's server storage (`storage:server`) under
// `notes/<sessionId>`, so the page and the backend see the same list and every open
// page updates when Claude adds one (`host.storage.server.onChange`). The message count
// comes from the session's history (`host.sessions.messages`, chat:read).

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */
/** @typedef {import('@claudeweb/plugin-sdk').PluginView<'inspector.section'>} SectionView */
/** @typedef {{ id: string, text: string, kind: 'decision' | 'fact' | 'todo', at: number }} Note */

/** @type {PluginHostApi | null} */
let host = null;
const sections = new Map();
const cleanups = [];

/** The storage key of a conversation's notes (shared with server.cjs). */
export function notesKey(sessionId) {
  return `notes/${sessionId}`;
}

const KIND_MARK = { decision: '✔', fact: 'ℹ', todo: '☐' };

/** The notes as plain lines, for a message to Claude. */
export function formatNotes(notes) {
  return (Array.isArray(notes) ? notes : []).map((note) => `- ${KIND_MARK[note.kind] ?? '-'} ${note.text}`).join('\n');
}

const t = (key, vars) => host?.i18n?.t(key, vars) ?? key;

function renderAll() {
  for (const render of sections.values()) void render();
}

async function readNotes(sessionId) {
  const server = host?.storage.server;
  if (!server) return null;
  const entry = await server.get(notesKey(sessionId));
  const value = entry.value && typeof entry.value === 'object' ? entry.value : {};
  return { notes: Array.isArray(value.notes) ? value.notes : [], revision: entry.revision };
}

async function recap() {
  const session = host?.context.session;
  if (!session || !host?.chat) return;
  try {
    const read = await readNotes(session.id);
    await host.chat.send(session.id, t('recapPrompt', { notes: formatNotes(read?.notes) || '-' }));
    host.ui.notify(t('sent'), 'success');
  } catch (error) {
    host?.ui.notify(t('failed', { message: error.message }), 'error');
  }
}

async function carry() {
  const session = host?.context.session;
  const project = host?.context.project;
  if (!session || !project || !host?.chat) return;
  try {
    const read = await readNotes(session.id);
    const text = t('carryPrompt', { title: session.title || session.id, notes: formatNotes(read?.notes) || '-' });
    await host.chat.create(project.path, text);
    host.ui.notify(t('started'), 'success');
  } catch (error) {
    host?.ui.notify(t('failed', { message: error.message }), 'error');
  }
}

/** @param {PluginHostApi} api */
export function activate(api) {
  host = api;
  cleanups.push(api.commands?.register('recap', recap) ?? (() => {}));
  cleanups.push(api.commands?.register('carry', carry) ?? (() => {}));
  // Claude (through the backend) or another device added or removed a note.
  cleanups.push(api.storage.server?.onChange((change) => {
    if (change.key.startsWith('notes/')) renderAll();
  }) ?? (() => {}));
  cleanups.push(api.onContextChange(renderAll));
  api.log?.('info', 'Session notes ready');
}

export function deactivate() {
  while (cleanups.length) cleanups.pop()();
  sections.clear();
  host = null;
}

function button(label, onClick) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.style.cssText = 'padding:2px 10px;border:1px solid hsl(var(--border));border-radius:calc(var(--radius) - 4px);background:transparent;color:inherit;font:inherit;cursor:pointer';
  element.addEventListener('click', onClick);
  return element;
}

function muted(text) {
  const element = document.createElement('div');
  element.style.color = 'hsl(var(--muted-foreground))';
  element.textContent = text;
  return element;
}

async function removeNote(sessionId, id) {
  const server = host?.storage.server;
  if (!server) return;
  const entry = await server.get(notesKey(sessionId));
  const value = entry.value && typeof entry.value === 'object' ? entry.value : {};
  const kept = (Array.isArray(value.notes) ? value.notes : []).filter((note) => note.id !== id);
  // ifRevision: if Claude saved a note in the meantime, this fails instead of dropping it.
  await server.set(notesKey(sessionId), { ...value, notes: kept }, { ifRevision: entry.revision });
}

/** @type {SectionView} */
const notes = {
  mount(container) {
    const root = document.createElement('div');
    root.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:6px 4px;font:13px/1.5 system-ui,sans-serif';
    container.appendChild(root);
    let generation = 0;
    const render = async () => {
      const current = ++generation;
      root.dir = host?.i18n?.dir ?? 'ltr';
      const session = host?.context.session;
      if (!session) { root.replaceChildren(); return; }
      if (!host?.storage.server) { root.replaceChildren(muted(t('needsStorage'))); return; }
      let read;
      let total = null;
      try {
        read = await readNotes(session.id);
        if (host?.sessions?.messages && host.permissions?.has('chat:read')) {
          total = (await host.sessions.messages(session.id, { limit: 1 })).total;
        }
      } catch (error) {
        if (current === generation) root.replaceChildren(muted(t('failed', { message: error.message })));
        return;
      }
      if (current !== generation) return;
      const children = [];
      if (total !== null) children.push(muted(t('messages', { count: total })));
      if (!read || read.notes.length === 0) children.push(muted(t('empty')));
      else {
        const list = document.createElement('ul');
        list.style.cssText = 'margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px';
        for (const note of read.notes) {
          const item = document.createElement('li');
          item.style.cssText = 'display:flex;gap:6px;align-items:flex-start';
          const text = document.createElement('span');
          text.style.flex = '1';
          text.textContent = `${KIND_MARK[note.kind] ?? '-'} ${note.text}`;
          const remove = button('×', () => void removeNote(session.id, note.id).catch((error) => host?.ui.notify(t('failed', { message: error.message }), 'error')));
          remove.title = t('remove');
          remove.setAttribute('aria-label', `${t('remove')}: ${note.text}`);
          item.append(text, remove);
          list.appendChild(item);
        }
        children.push(list);
      }
      if (host?.chat) {
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px';
        actions.append(button(t('recap'), () => void recap()));
        if (host.context.project) actions.append(button(t('carry'), () => void carry()));
        children.push(actions);
      }
      root.replaceChildren(...children);
    };
    sections.set(container, render);
    void render();
  },
  unmount(container) {
    sections.delete(container);
    container.replaceChildren();
  },
};

export const views = { notes };
