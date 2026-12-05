// Webhook notifier: a backend-only plugin with settings (manifest `configSchema`).
// ClaudeWeb draws the settings form (Extension details > Settings) and keeps the
// webhook URL, marked `x-secret`, on the server: only this backend reads it, through
//   GET /api/plugin-host/v1/config
// It follows the event stream (GET /api/plugin-host/v1/events), which also carries
// `event: host` frames such as { type: 'config:changed' } when the user saves.
// No dependencies; with @claudeweb/plugin-sdk, createHostClient() wraps these calls
// (host.config.get(), host.config.watch(), host.events.stream()).
'use strict';

const http = require('node:http');

const HOST = String(process.env.CLAUDEWEB_HOST_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.CLAUDEWEB_PLUGIN_TOKEN || '';

/** Whether a finished run should be reported with these settings. */
function shouldNotify(config, run) {
  if (!config || !config.webhookUrl) return false;
  const outcomes = Array.isArray(config.outcomes) ? config.outcomes : ['completed', 'error'];
  if (!outcomes.includes(run.outcome)) return false;
  return (run.durationMs ?? 0) >= (Number(config.minDurationSec) || 0) * 1000;
}

/** The webhook body: `{ text }` for chat tools, or every field. */
function buildPayload(config, run) {
  const seconds = Math.round((run.durationMs ?? 0) / 1000);
  const verb = run.outcome === 'completed' ? 'finished' : run.outcome === 'error' ? 'failed' : 'was stopped';
  const text = `Claude ${verb} after ${seconds} s${run.sessionId ? ` (session ${run.sessionId})` : ''}.`;
  if (config.format === 'json') return { text, outcome: run.outcome, durationMs: run.durationMs ?? null, sessionId: run.sessionId ?? null };
  return { text };
}

function hostFetch(route, init = {}) {
  return fetch(`${HOST}/api/plugin-host/v1${route}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) },
  });
}

let config = null;

async function loadConfig() {
  const response = await hostFetch('/config');
  if (!response.ok) throw new Error(`settings: HTTP ${response.status}`);
  config = (await response.json()).values;
  console.log(config.webhookUrl ? 'Settings loaded' : 'No webhook URL yet: add one in Settings');
}

async function post(run) {
  try {
    const response = await fetch(config.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildPayload(config, run)),
      signal: AbortSignal.timeout(10_000),
    });
    console.log(`Notified (${run.outcome}): HTTP ${response.status}`);
  } catch (error) {
    console.warn(`Webhook failed: ${error.message}`);
  }
}

const startedAt = new Map();

function onAgentEvent(event) {
  if (event.type === 'run:started') startedAt.set(event.sessionId, event.timestamp || Date.now());
  if (event.type !== 'run:finished') return;
  const started = startedAt.get(event.sessionId);
  startedAt.delete(event.sessionId);
  const run = { outcome: event.outcome, sessionId: event.sessionId, durationMs: started ? (event.timestamp || Date.now()) - started : null };
  if (shouldNotify(config, run)) void post(run);
}

/** Reads `event:` / `data:` blocks from the stream. */
async function follow() {
  const response = await hostFetch('/events', { headers: { accept: 'text/event-stream' } });
  if (!response.ok || !response.body) throw new Error(`events: HTTP ${response.status}`);
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const name = /^event: ?(.*)$/m.exec(block)?.[1];
      const data = /^data: ?(.*)$/m.exec(block)?.[1];
      if (!data) continue;
      const payload = JSON.parse(data);
      if (name === 'agent') onAgentEvent(payload);
      else if (name === 'host' && payload.type === 'config:changed') await loadConfig();
    }
  }
}

async function main() {
  const server = http.createServer((req, res) => {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
  server.listen(0, '127.0.0.1', () => {
    process.stdout.write(`${JSON.stringify({ ready: true, port: server.address().port })}\n`);
  });
  for (let delay = 1000; ; delay = Math.min(delay * 2, 60_000)) {
    try {
      await loadConfig();
      await follow();
      delay = 1000;
    } catch (error) {
      console.warn(`${error.message}; retrying in ${delay / 1000} s`);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

if (require.main === module) void main();

module.exports = { buildPayload, shouldNotify };
