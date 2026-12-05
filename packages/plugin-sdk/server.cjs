'use strict';

/**
 * Backend helpers for a ClaudeWeb plugin's `server` entry (Node.js 18+, no dependencies).
 *
 * ClaudeWeb starts the backend with CLAUDEWEB_HOST_URL and CLAUDEWEB_PLUGIN_TOKEN in its
 * environment (plugin API v3, capability `host-api-v1`). The token identifies this plugin;
 * every call is checked against the permissions the user granted in Settings.
 */

class HostApiError extends Error {
  constructor(message, { status, code, details } = {}) {
    super(message);
    this.name = 'HostApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function encodeKey(key) {
  return String(key).split('/').map(encodeURIComponent).join('/');
}

function createHostClient(options = {}) {
  const url = String(options.url || process.env.CLAUDEWEB_HOST_URL || '').replace(/\/+$/, '');
  const token = options.token || process.env.CLAUDEWEB_PLUGIN_TOKEN || '';
  const fetchImpl = options.fetch || globalThis.fetch;
  if (!url || !token) {
    throw new Error('CLAUDEWEB_HOST_URL / CLAUDEWEB_PLUGIN_TOKEN are not set. Run the backend from ClaudeWeb (plugin API v3) or pass { url, token }.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('global fetch is unavailable; Node.js 18 or later is required.');
  }

  function send(method, route, body, extra = {}) {
    return fetchImpl(`${url}/api/plugin-host/v1${route}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(extra.headers || {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(extra.signal ? { signal: extra.signal } : {}),
    });
  }

  async function failure(response, method, route) {
    let data = null;
    try { data = await response.json(); } catch { /* empty body */ }
    const error = data && data.error ? data.error : {};
    return new HostApiError(
      typeof error.message === 'string' ? error.message : `Host API ${method} ${route} failed (HTTP ${response.status})`,
      { status: response.status, code: error.code, details: error.details },
    );
  }

  async function request(method, route, body) {
    const response = await send(method, route, body);
    if (!response.ok) throw await failure(response, method, route);
    try { return await response.json(); } catch { return null; }
  }

  /** Opens an SSE route and yields `{ event, data }` frames until it ends or `signal` aborts. */
  async function* stream(method, route, body, signal, headers) {
    const response = await send(method, route, body, { signal, headers: { accept: 'text/event-stream', ...(headers || {}) } });
    if (!response.ok) throw await failure(response, method, route);
    yield* readServerSentEvents(response.body);
  }

  const query = (params) => {
    const entries = Object.entries(params || {}).filter(([, value]) => value !== undefined && value !== null);
    return entries.length ? `?${entries.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')}` : '';
  };

  const revisionQuery = (ifRevision) => (ifRevision === undefined ? '' : `?ifRevision=${encodeURIComponent(ifRevision)}`);

  return {
    /** Plugin name, host version, API version, capabilities and the current permission state. */
    info: () => request('GET', '/info'),
    /** Requires the `storage:server` permission. */
    storage: {
      list: () => request('GET', '/storage'),
      get: (key) => request('GET', `/storage/${encodeKey(key)}`),
      set: (key, value, setOptions = {}) => request('PUT', `/storage/${encodeKey(key)}`, {
        value,
        ...(setOptions.ifRevision !== undefined ? { ifRevision: setOptions.ifRevision } : {}),
      }),
      delete: (key, deleteOptions = {}) => request('DELETE', `/storage/${encodeKey(key)}${revisionQuery(deleteOptions.ifRevision)}`),
    },
    /** `list` and `get` require `sessions:read`; `messages` requires `chat:read`. */
    sessions: {
      list: (params = {}) => request('GET', `/sessions${query(params)}`),
      get: (sessionId) => request('GET', `/sessions/${encodeURIComponent(sessionId)}`),
      messages: (sessionId, params = {}) => request('GET', `/sessions/${encodeURIComponent(sessionId)}/messages${query(params)}`),
    },
    /** Requires `notifications`: sent through the user's channels (web push, desktop); at most 10 a minute. */
    notifications: {
      send: (notification) => request('POST', '/notifications', notification),
    },
    /** Requires `chat:write`. A message to a busy session is queued and sent when it is idle. */
    chat: {
      send: (sessionId, text, sendOptions = {}) => request('POST', '/chat/send', { ...sendOptions, sessionId, text }),
      create: (projectPath, text, createOptions = {}) => request('POST', '/chat/create', { ...createOptions, projectPath, text }),
      abort: (sessionId) => request('POST', `/chat/${encodeURIComponent(sessionId)}/abort`, {}),
    },
    /**
     * Conversation events (`agent-events-v2`). `stream()` replays stored events after
     * `since` and then follows live ones; what arrives depends on the plugin's grants.
     */
    events: {
      replay: (since = 0) => request('GET', `/events/replay${query({ since })}`),
      async *stream(streamOptions = {}) {
        const since = streamOptions.since;
        for await (const frame of stream('GET', `/events${query({ since })}`, undefined, streamOptions.signal)) {
          if (frame.event === 'agent') yield frame.data;
        }
      },
    },
    /**
     * This plugin's settings (`configSchema`, capability `config-schema-v1`), secrets included.
     * `set` takes a patch: a value sets a setting, `null` resets it to its default.
     */
    config: {
      get: () => request('GET', '/config'),
      set: (values) => request('PUT', '/config', { values }),
      /** Yields `{ type: 'config:changed', revision, keys }` each time the user saves the settings. */
      async *watch(watchOptions = {}) {
        for await (const frame of stream('GET', '/events', undefined, watchOptions.signal)) {
          if (frame.event === 'host' && frame.data && frame.data.type === 'config:changed') yield frame.data;
        }
      },
    },
    /**
     * Backend services of other plugins (`services-v1`). A call goes to the plugin that
     * declares the service in `provides` with `server: true`; the reply is its `result`.
     */
    services: {
      describe: (name) => request('GET', `/services/${encodeURIComponent(name)}`),
      async call(name, method, args) {
        const reply = await request('POST', `/services/${encodeURIComponent(name)}/${encodeURIComponent(method)}`, { args: args === undefined ? null : args });
        return reply ? reply.result : null;
      },
    },
    /** Requires `claude:query`: one stateless Claude reply with no tools, streamed as text. */
    claude: {
      async *stream(prompt, queryOptions = {}) {
        const { signal, ...rest } = queryOptions;
        for await (const frame of stream('POST', '/claude/query', { ...rest, prompt }, signal)) {
          if (frame.event === 'text') yield frame.data.text;
          else if (frame.event === 'error') throw new HostApiError(frame.data.message || 'Claude query failed', { code: 'CLAUDE_QUERY_FAILED' });
        }
      },
      async query(prompt, queryOptions = {}) {
        let text = '';
        for await (const chunk of this.stream(prompt, queryOptions)) text += chunk;
        return text;
      },
    },
  };
}

/** Parses a fetch body (web ReadableStream or Node stream) into `{ event, data }` frames. */
async function* readServerSentEvents(body) {
  if (!body) return;
  const decoder = new TextDecoder();
  let buffer = '';
  const chunks = typeof body.getReader === 'function'
    ? (async function* read() {
      const reader = body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally { reader.releaseLock(); }
    }())
    : body;
  for await (const chunk of chunks) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      let event = 'message';
      const data = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (data.length === 0) continue;
      let parsed = data.join('\n');
      try { parsed = JSON.parse(parsed); } catch { /* plain text */ }
      yield { event, data: parsed };
    }
  }
}

function readJsonBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('Request body is too large')); req.destroy(); return; }
      parts.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      try { resolve(text ? JSON.parse(text) : {}); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

/**
 * Routes ClaudeWeb's agent calls for a plain Node `http` server:
 * `POST /claude-hooks/<Event>` to `handlers.hooks[Event](payload)` and
 * `POST /claude-tools/<name>` to `handlers.tools[name](input, payload)`.
 * Returns false (without answering) for any other request.
 */
function createAgentRequestHandler(handlers = {}) {
  const hooks = handlers.hooks || {};
  const tools = handlers.tools || {};
  return async function handleAgentRequest(req, res) {
    const match = /^\/claude-(hooks|tools)\/([A-Za-z0-9_-]+)$/.exec((req.url || '').split('?')[0]);
    if (!match || req.method !== 'POST') return false;
    const handler = match[1] === 'hooks' ? hooks[match[2]] : tools[match[2]];
    const reply = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value === undefined ? {} : value));
    };
    if (typeof handler !== 'function') {
      reply(404, { error: `No handler for ${match[1]} ${match[2]}` });
      return true;
    }
    try {
      const payload = await readJsonBody(req);
      const result = match[1] === 'hooks' ? await handler(payload) : await handler(payload.input || {}, payload);
      reply(200, result);
    } catch (error) {
      reply(500, { error: error && error.message ? error.message : String(error) });
    }
    return true;
  };
}

/**
 * Answers calls to the services this plugin `provides` (with `server: true`) in a plain Node
 * `http` server: `POST /claudeweb-services/<service>/<method>` runs
 * `services[service][method](args, { caller, service, method })` and replies `{ result }`.
 * Returns false (without answering) for any other request.
 */
function createServiceRequestHandler(services = {}, handlerOptions = {}) {
  const limit = handlerOptions.maxBodyBytes || 1024 * 1024;
  return async function handleServiceRequest(req, res) {
    const match = /^\/claudeweb-services\/([^/]+)\/([^/]+)$/.exec((req.url || '').split('?')[0]);
    if (!match || req.method !== 'POST') return false;
    const reply = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    let service;
    let method;
    try {
      service = decodeURIComponent(match[1]);
      method = decodeURIComponent(match[2]);
    } catch {
      reply(400, { error: 'Invalid service path' });
      return true;
    }
    const implementation = Object.prototype.hasOwnProperty.call(services, service) ? services[service] : null;
    const handler = implementation && Object.prototype.hasOwnProperty.call(implementation, method) ? implementation[method] : null;
    if (typeof handler !== 'function') {
      reply(404, { error: `No method ${method} on service ${service}` });
      return true;
    }
    try {
      const payload = await readJsonBody(req, limit);
      const caller = typeof payload.caller === 'string' ? payload.caller : String(req.headers['x-claudeweb-caller'] || '');
      const result = await handler.call(implementation, payload.args === undefined ? null : payload.args, { caller, service, method });
      reply(200, { result: result === undefined ? null : result });
    } catch (error) {
      reply(500, { error: error && error.message ? error.message : String(error) });
    }
    return true;
  };
}

/** Tells ClaudeWeb the backend is listening. Must be printed within 10 seconds of start. */
function reportReady(port) {
  process.stdout.write(`${JSON.stringify({ ready: true, port })}\n`);
}

module.exports = { createAgentRequestHandler, createHostClient, createServiceRequestHandler, HostApiError, readServerSentEvents, reportReady };
