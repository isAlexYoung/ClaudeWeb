// Session notes, the backend. ClaudeWeb serves the manifest's `contributes.tools` to
// Claude as an MCP server (`claudeweb-plugin-session-notes`, permission agent:tools)
// and forwards each call here:
//   POST /claude-tools/save_note   { tool, input: { text, kind? }, sessionId, cwd }
//   POST /claude-tools/list_notes  { tool, input: {}, sessionId, cwd }
// The notes go to the plugin's server storage (storage:server) under
// `notes/<sessionId>`, with the conversation's title read once from
// GET /api/plugin-host/v1/sessions/<id> (sessions:read). The page (index.js) reads the
// same key and updates when it changes. `contributes.systemPromptAppend` tells Claude
// when to use the tools; the user can read or leave out that text in the plugin's
// details. Everything printed goes to the plugin's log.
// No dependencies; with @claudeweb/plugin-sdk, createAgentRequestHandler() routes the
// tool calls and createHostClient() wraps the host API.
'use strict';

const crypto = require('node:crypto');
const http = require('node:http');

const HOST = String(process.env.CLAUDEWEB_HOST_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.CLAUDEWEB_PLUGIN_TOKEN || '';
const MAX_NOTES = 200;
const MAX_TEXT = 500;
const KINDS = ['decision', 'fact', 'todo'];

const notesKey = (sessionId) => `notes/${sessionId}`;

/** The stored value with one more note; throws on bad input. Pure, for tests. */
function addNote(stored, input, now = Date.now(), id = crypto.randomUUID()) {
  const text = String(input && input.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) throw new Error('text is required');
  const kind = KINDS.includes(input.kind) ? input.kind : 'decision';
  const value = stored && typeof stored === 'object' ? stored : {};
  const notes = Array.isArray(value.notes) ? value.notes : [];
  if (notes.some((note) => note.text.toLowerCase() === text.toLowerCase())) return { value, added: false };
  return { value: { ...value, notes: [...notes, { id, text, kind, at: now }].slice(-MAX_NOTES) }, added: true };
}

/** What list_notes answers. Pure, for tests. */
function describeNotes(stored) {
  const notes = stored && Array.isArray(stored.notes) ? stored.notes : [];
  if (notes.length === 0) return 'No notes have been saved for this conversation yet.';
  return notes.map((note, index) => `${index + 1}. [${note.kind}] ${note.text}`).join('\n');
}

async function hostFetch(route, init = {}) {
  const response = await fetch(`${HOST}/api/plugin-host/v1${route}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...(init.headers || {}) },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.error?.message || `HTTP ${response.status}`);
    error.code = body?.error?.code;
    throw error;
  }
  return body;
}

async function sessionTitle(sessionId) {
  try {
    const session = await hostFetch(`/sessions/${encodeURIComponent(sessionId)}`);
    return session.summary || null;
  } catch (error) {
    console.warn(`Could not read the session title (${error.message}); grant sessions:read to keep it`);
    return null;
  }
}

/** Saves with the storage revision, retrying when the page or another call wrote first. */
async function saveNote(sessionId, input) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const entry = await hostFetch(`/storage/${notesKey(sessionId)}`);
    const stored = entry.value || {};
    const { value, added } = addNote(stored, input);
    if (!added) return 'That note is already saved.';
    if (!value.title) value.title = await sessionTitle(sessionId);
    try {
      await hostFetch(`/storage/${notesKey(sessionId)}`, { method: 'PUT', body: JSON.stringify({ value, ifRevision: entry.revision }) });
      console.log(`Saved a ${value.notes.at(-1).kind} note for ${sessionId}`);
      return `Saved. This conversation has ${value.notes.length} note(s).`;
    } catch (error) {
      if (error.code !== 'PLUGIN_STORAGE_CONFLICT') throw error;
    }
  }
  throw new Error('the notes kept changing; try again');
}

const TOOLS = {
  async save_note(input, sessionId) {
    if (!sessionId) return { content: [{ type: 'text', text: 'Notes need a saved conversation.' }], isError: true };
    return saveNote(sessionId, input);
  },
  async list_notes(_input, sessionId) {
    if (!sessionId) return describeNotes(null);
    const entry = await hostFetch(`/storage/${notesKey(sessionId)}`);
    return describeNotes(entry.value);
  },
};

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function handle(req, res) {
  const match = /^\/claude-tools\/([A-Za-z0-9_-]+)$/.exec(req.url || '');
  if (req.method !== 'POST' || !match || !Object.prototype.hasOwnProperty.call(TOOLS, match[1])) {
    return reply(res, 404, { error: 'Not found' });
  }
  const payload = await readJson(req);
  try {
    return reply(res, 200, await TOOLS[match[1]](payload.input || {}, payload.sessionId || null));
  } catch (error) {
    console.warn(`${match[1]} failed: ${error.message}`);
    return reply(res, 200, { content: [{ type: 'text', text: `Could not ${match[1].replace('_', ' ')}: ${error.message}` }], isError: true });
  }
}

if (require.main === module) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => reply(res, 500, { error: error.message }));
  });
  server.listen(0, '127.0.0.1', () => {
    process.stdout.write(`${JSON.stringify({ ready: true, port: server.address().port })}\n`);
  });
}

module.exports = { addNote, describeNotes, notesKey, TOOLS };
