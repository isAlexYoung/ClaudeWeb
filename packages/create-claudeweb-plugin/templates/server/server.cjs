// __DISPLAY_NAME__ backend. ClaudeWeb starts it with `node server.cjs` and forwards
// host.rpc(method, '/path') from the browser to http://127.0.0.1:<port>/path.
'use strict';

const http = require('node:http');

const { createHostClient, reportReady } = require('./host-client.cjs');

// CLAUDEWEB_HOST_URL and CLAUDEWEB_PLUGIN_TOKEN are set by ClaudeWeb (plugin API v3).
const host = createHostClient();
const NOTES_KEY = 'notes';

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

async function readNotes() {
  const entry = await host.storage.get(NOTES_KEY);
  return { notes: Array.isArray(entry.value) ? entry.value : [], revision: entry.revision };
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/notes') {
      send(res, 200, await readNotes());
      return;
    }
    if (req.method === 'POST' && req.url === '/notes') {
      const { text } = await readJson(req);
      if (typeof text !== 'string' || !text.trim()) {
        send(res, 400, { error: 'text is required' });
        return;
      }
      // Optimistic lock: retry when another device or tab wrote in between.
      for (let attempt = 0; attempt < 3; attempt++) {
        const { notes, revision } = await readNotes();
        const next = [...notes, { text: text.trim().slice(0, 500), at: Date.now() }].slice(-50);
        try {
          await host.storage.set(NOTES_KEY, next, { ifRevision: revision });
          send(res, 200, { notes: next });
          return;
        } catch (error) {
          if (error.code !== 'PLUGIN_STORAGE_CONFLICT') throw error;
        }
      }
      send(res, 409, { error: 'Notes changed too often, try again' });
      return;
    }
    send(res, 404, { error: 'Not found' });
  } catch (error) {
    // PLUGIN_PERMISSION_DENIED means the user has not granted storage:server yet.
    const status = error.status === 403 ? 403 : 500;
    console.error(`[${req.method} ${req.url}]`, error.message);
    send(res, status, { error: error.message, code: error.code });
  }
});

server.listen(0, '127.0.0.1', async () => {
  const { port } = server.address();
  reportReady(port);
  try {
    const info = await host.info();
    console.log(`Backend ready for ${info.pluginName} on API v${info.apiVersion}; granted: ${info.permissions.granted.join(', ') || 'none'}`);
  } catch (error) {
    console.error('Host API unavailable:', error.message);
  }
});
