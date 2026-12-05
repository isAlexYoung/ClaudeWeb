import { api } from '@/shared/api';
import { COMPOSER_TEXT_MAX, getComposerBridge } from '@/modules/plugins/composerBridge';
import type {
  PluginAgentEvent,
  PluginAgentEventReplay,
  PluginChatSendResult,
  PluginClaudeQueryOptions,
  PluginHostApi,
  PluginSessionDetails,
  PluginSessionMessages,
  PluginSessionPage,
} from '@/shared/types';

/**
 * API v3 conversation members of the plugin host (`host.sessions`, `host.chat`,
 * `host.claude`, `host.events.replay`). The server checks every grant; these
 * objects exist only when the grant does, so plugins can feature-detect.
 */

export const PLUGIN_AGENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  'run:started',
  'run:finished',
  'chat:message',
  'chat:delta',
  'chat:error',
  'tool:started',
  'tool:finished',
  'permission:requested',
  'permission:resolved',
  'task:updated',
  'session:created',
  'session:renamed',
  'session:deleted',
  'session:archived',
  'cron:changed',
]);

const CONTENT_ONLY_EVENTS = new Set(['chat:message', 'chat:delta', 'chat:error']);
const CONTENT_FIELDS = ['input', 'output', 'summary', 'description', 'text'];
const SESSION_FIELDS = ['title', 'projectPath'];
const CRON_CONTENT_FIELDS = ['prompt', 'reason'];

/** Same rule as the server's `eventForPlugin`: what a plugin with these grants may see. */
export function agentEventForPlugin(event: PluginAgentEvent, granted: ReadonlySet<string>): PluginAgentEvent | null {
  if (granted.has('chat:read')) return event;
  if (CONTENT_ONLY_EVENTS.has(event.type)) return null;
  const copy = { ...event } as Record<string, unknown>;
  for (const field of CONTENT_FIELDS) delete copy[field];
  if (event.type.startsWith('session:') && !granted.has('sessions:read')) {
    for (const field of SESSION_FIELDS) delete copy[field];
  }
  if (event.type === 'cron:changed' && Array.isArray(copy.crons)) {
    copy.crons = (copy.crons as Record<string, unknown>[]).map((cron) => {
      const job = { ...cron };
      for (const field of CRON_CONTENT_FIELDS) delete job[field];
      return job;
    });
  }
  return copy as PluginAgentEvent;
}

export function isPluginAgentEvent(value: unknown): value is PluginAgentEvent {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.type === 'string' && PLUGIN_AGENT_EVENT_TYPES.has(record.type)
    && typeof record.seq === 'number' && typeof record.sessionId === 'string';
}

type HostError = Error & { status?: number; code?: string; details?: unknown };

async function readJson<T>(response: Response, label: string): Promise<T> {
  let body: any = null;
  try { body = await response.json(); } catch { /* empty body */ }
  if (!response.ok) {
    const message = typeof body?.error?.message === 'string'
      ? body.error.message
      : typeof body?.error === 'string' ? body.error : `${label} failed (HTTP ${response.status})`;
    const error: HostError = Object.assign(new Error(message), { status: response.status });
    if (typeof body?.error?.code === 'string') error.code = body.error.code;
    if (body?.error?.details !== undefined) error.details = body.error.details;
    throw error;
  }
  return body as T;
}

/** Reads a `text/event-stream` body as `{ event, data }` frames (data JSON-parsed when possible). */
export async function* readServerSentEvents(body: ReadableStream<Uint8Array> | null): AsyncGenerator<{ event: string; data: any }> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');
        let event = 'message';
        const data: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length === 0) continue;
        let parsed: unknown = data.join('\n');
        try { parsed = JSON.parse(parsed as string); } catch { /* plain text */ }
        yield { event, data: parsed };
      }
    }
  } finally {
    reader.releaseLock();
  }
}

type ChatMembers = NonNullable<PluginHostApi['chat']>;

type AgentMembers = Pick<PluginHostApi, 'sessions' | 'chat' | 'claude' | 'notifications' | 'composer'> & {
  replay: NonNullable<PluginHostApi['events']['replay']>;
};

/** Builds the members the plugin's grants allow; `signal` ends Claude queries when the plugin stops. */
export function createPluginAgentMembers(pluginName: string, granted: ReadonlySet<string>, signal: AbortSignal): AgentMembers {
  const members: AgentMembers = {
    async replay(since = 0) {
      const replay = await readJson<PluginAgentEventReplay>(await api.plugins.agentEvents(pluginName, since), 'Event replay');
      return { ...replay, events: replay.events.filter(isPluginAgentEvent) };
    },
  };

  if (granted.has('sessions:read') || granted.has('chat:read')) {
    members.sessions = {
      async list(params = {}) {
        return readJson<PluginSessionPage>(await api.plugins.sessions(pluginName, params), 'Session list');
      },
      async get(sessionId) {
        return readJson<PluginSessionDetails>(await api.plugins.session(pluginName, sessionId), 'Session read');
      },
      async messages(sessionId, params = {}) {
        return readJson<PluginSessionMessages>(await api.plugins.sessionMessages(pluginName, sessionId, params), 'Transcript read');
      },
    };
  }

  if (granted.has('chat:write')) {
    members.chat = {
      async send(sessionId, text, options = {}) {
        return readJson<PluginChatSendResult>(await api.plugins.chatSend(pluginName, { ...options, sessionId, text }), 'Send');
      },
      async create(projectPath, text, options = {}) {
        return readJson<Awaited<ReturnType<ChatMembers['create']>>>(
          await api.plugins.chatCreate(pluginName, { ...options, projectPath, text }),
          'New chat',
        );
      },
      async abort(sessionId) {
        return readJson<Awaited<ReturnType<ChatMembers['abort']>>>(await api.plugins.chatAbort(pluginName, sessionId), 'Stop');
      },
    };
  }

  if (granted.has('chat:write') || granted.has('chat:read')) {
    const canWrite = granted.has('chat:write');
    const requireWrite = (method: string) => {
      if (!canWrite) throw new Error(`host.composer.${method} needs the chat:write permission`);
    };
    const readText = (value: unknown) => {
      if (typeof value !== 'string') throw new Error('Expected text');
      if (value.length > COMPOSER_TEXT_MAX) throw new Error(`Text may be at most ${COMPOSER_TEXT_MAX} characters`);
      return value;
    };
    // Each call reaches the composer on screen now; false (or null) when no chat is open.
    members.composer = {
      async sessionId() {
        return getComposerBridge()?.sessionId ?? null;
      },
      async getText() {
        if (!granted.has('chat:read')) throw new Error('host.composer.getText needs the chat:read permission');
        const bridge = getComposerBridge();
        return bridge ? bridge.getText() : null;
      },
      async insert(text) {
        requireWrite('insert');
        const value = readText(text);
        const bridge = getComposerBridge();
        if (!bridge) return false;
        bridge.insert(value);
        return true;
      },
      async setText(text) {
        requireWrite('setText');
        const value = readText(text);
        const bridge = getComposerBridge();
        if (!bridge) return false;
        bridge.setText(value);
        return true;
      },
      async focus() {
        requireWrite('focus');
        const bridge = getComposerBridge();
        if (!bridge) return false;
        bridge.focus();
        return true;
      },
    };
  }

  if (granted.has('claude:query')) {
    const stream = async function* stream(prompt: string, options: PluginClaudeQueryOptions = {}): AsyncGenerator<string> {
      const { signal: callerSignal, ...body } = options;
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      callerSignal?.addEventListener('abort', abort, { once: true });
      try {
        const response = await api.plugins.claudeQuery(pluginName, { ...body, prompt }, controller.signal);
        if (!response.ok) await readJson(response, 'Claude query');
        for await (const frame of readServerSentEvents(response.body)) {
          if (frame.event === 'text' && typeof frame.data?.text === 'string') yield frame.data.text;
          else if (frame.event === 'error') throw new Error(typeof frame.data?.message === 'string' ? frame.data.message : 'Claude query failed');
        }
      } finally {
        signal.removeEventListener('abort', abort);
        callerSignal?.removeEventListener('abort', abort);
      }
    };
    members.claude = {
      stream,
      async query(prompt, options) {
        let text = '';
        for await (const chunk of stream(prompt, options)) text += chunk;
        return text;
      },
    };
  }

  if (granted.has('notifications')) {
    members.notifications = {
      async send(notification) {
        return readJson<{ sent: true }>(await api.plugins.notify(pluginName, notification), 'Notification');
      },
    };
  }

  return members;
}
