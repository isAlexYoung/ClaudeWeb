import type { RunActivity } from '@/shared/agent-extensions.js';
import type { NormalizedMessage } from '@/shared/types.js';

/**
 * Conversation events for plugins (`agent-events-v2`): what happens in every
 * session, in one stream with a global `seq`. Backends read it over SSE from the
 * host API, browsers get it as `plugin_event` WebSocket frames. What each plugin
 * sees depends on its grants (see `eventForPlugin`).
 */
export type PluginAgentEvent = {
  seq: number;
  timestamp: number;
  type: PluginAgentEventType;
  sessionId: string;
  [field: string]: unknown;
};

export const PLUGIN_AGENT_EVENT_TYPES = [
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
] as const;
export type PluginAgentEventType = (typeof PLUGIN_AGENT_EVENT_TYPES)[number];

/** Events that carry conversation text and are only delivered with `chat:read`. */
const CONTENT_ONLY_EVENTS = new Set<PluginAgentEventType>(['chat:message', 'chat:delta', 'chat:error']);
/** Fields removed from tool, permission and task events without `chat:read`. */
const CONTENT_FIELDS = ['input', 'output', 'summary', 'description', 'text'];
/** Fields of each scheduled job in `cron:changed` removed without `chat:read`: what is sent when it fires. */
const CRON_CONTENT_FIELDS = ['prompt', 'reason'];
/** Fields removed from session events without `sessions:read` (or `chat:read`). */
const SESSION_FIELDS = ['title', 'projectPath'];

const BUFFER_SIZE = 1000;
const MAX_TEXT = 20_000;
const MAX_OUTPUT = 4_000;
const MAX_OPEN_TOOLS = 2_000;

function clip(value: unknown, limit: number): string {
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** The copy of an event one plugin may see, or null when it may not see it at all. */
export function eventForPlugin(event: PluginAgentEvent, granted: ReadonlySet<string> | readonly string[]): PluginAgentEvent | null {
  const grants = granted instanceof Set ? granted : new Set(granted as readonly string[]);
  if (grants.has('chat:read')) return event;
  if (CONTENT_ONLY_EVENTS.has(event.type)) return null;
  const copy: PluginAgentEvent = { ...event };
  for (const field of CONTENT_FIELDS) delete copy[field];
  if (event.type.startsWith('session:') && !grants.has('sessions:read')) {
    for (const field of SESSION_FIELDS) delete copy[field];
  }
  if (event.type === 'cron:changed' && Array.isArray(event.crons)) {
    copy.crons = event.crons.map((cron) => {
      const job = { ...(cron as Record<string, unknown>) };
      for (const field of CRON_CONTENT_FIELDS) delete job[field];
      return job;
    });
  }
  return copy;
}

/** The fields of one scheduled job a plugin gets in `cron:changed`. */
function cronForEvent(cron: Record<string, unknown>): Record<string, unknown> {
  return {
    id: cron.id ?? null,
    kind: cron.kind ?? null,
    schedule: cron.schedule ?? null,
    humanSchedule: cron.humanSchedule ?? null,
    recurring: cron.recurring === true,
    nextFireAt: typeof cron.nextFireAt === 'number' ? cron.nextFireAt : null,
    expiresAt: typeof cron.expiresAt === 'number' ? cron.expiresAt : null,
    prompt: clip(cron.prompt, MAX_OUTPUT),
    ...(cron.reason ? { reason: clip(cron.reason, MAX_OUTPUT) } : {}),
  };
}

type Listener = (event: PluginAgentEvent) => void;

export function createPluginEventService(options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  let seq = 0;
  const buffer: PluginAgentEvent[] = [];
  const listeners = new Set<Listener>();
  const openTools = new Map<string, { name: string; startedAt: number }>();

  function publish(type: PluginAgentEventType, sessionId: string, fields: Record<string, unknown>, buffered = true): void {
    const event: PluginAgentEvent = { seq: 0, timestamp: now(), type, sessionId, ...fields };
    if (buffered) {
      seq += 1;
      event.seq = seq;
      buffer.push(event);
      if (buffer.length > BUFFER_SIZE) buffer.splice(0, buffer.length - BUFFER_SIZE);
    } else {
      // Deltas are live only, like the run registry's: they carry the seq of the last stored event.
      event.seq = seq;
    }
    for (const listener of listeners) {
      try { listener(event); } catch { /* a listener must not break the others */ }
    }
  }

  function fromMessage(message: NormalizedMessage): void {
    const sessionId = message.sessionId;
    if (!sessionId) return;
    switch (message.kind) {
      case 'text':
        if (message.role === 'user' || message.role === 'assistant') {
          publish('chat:message', sessionId, {
            messageId: message.id,
            role: message.role,
            text: clip(message.content ?? message.text, MAX_TEXT),
          });
        }
        return;
      case 'stream_delta':
        if (message.blockType === 'thinking') return;
        publish('chat:delta', sessionId, { text: clip(message.content, MAX_TEXT) }, false);
        return;
      case 'error':
        publish('chat:error', sessionId, { message: clip(message.content, MAX_OUTPUT) });
        return;
      case 'tool_use': {
        const toolId = message.toolId ?? message.id;
        const toolName = message.toolName ?? 'unknown';
        openTools.set(toolId, { name: toolName, startedAt: now() });
        if (openTools.size > MAX_OPEN_TOOLS) openTools.delete(openTools.keys().next().value as string);
        publish('tool:started', sessionId, { toolId, toolName, input: message.toolInput ?? null });
        return;
      }
      case 'tool_result': {
        const toolId = message.toolId ?? '';
        const open = openTools.get(toolId);
        openTools.delete(toolId);
        publish('tool:finished', sessionId, {
          toolId,
          toolName: open?.name ?? message.toolName ?? null,
          isError: message.toolResult?.isError === true || message.isError === true,
          durationMs: open ? Math.max(0, now() - open.startedAt) : null,
          output: clip(message.toolResult?.content, MAX_OUTPUT),
        });
        return;
      }
      case 'permission_request':
        publish('permission:requested', sessionId, {
          requestId: message.requestId ?? null,
          toolName: message.toolName ?? null,
          input: message.input ?? null,
        });
        return;
      case 'permission_resolved':
      case 'permission_cancelled':
        publish('permission:resolved', sessionId, {
          requestId: message.requestId ?? null,
          outcome: message.kind === 'permission_cancelled' ? 'cancelled' : 'resolved',
        });
        return;
      case 'task_status':
        publish('task:updated', sessionId, {
          taskId: message.taskId ?? null,
          toolUseId: message.toolUseId ?? null,
          event: message.event ?? null,
          status: message.status ?? null,
          summary: message.summary ?? null,
          description: message.description ?? null,
        });
        return;
      case 'complete': {
        const record = message as NormalizedMessage & { exitCode?: number; aborted?: boolean; success?: boolean };
        const outcome = record.aborted === true
          ? 'cancelled'
          : record.success === false || (typeof record.exitCode === 'number' && record.exitCode !== 0) ? 'error' : 'completed';
        publish('run:finished', sessionId, { outcome, exitCode: typeof record.exitCode === 'number' ? record.exitCode : null });
        return;
      }
      case 'session_crons': {
        // The session's whole schedule each time it changes (created, deleted, fired, expired).
        const crons = Array.isArray((message as { crons?: unknown }).crons) ? (message as { crons: Record<string, unknown>[] }).crons : [];
        publish('cron:changed', sessionId, { crons: crons.map(cronForEvent) });
        return;
      }
      default:
    }
  }

  return {
    /** Feeds one run registry / sessions service report into the stream. */
    ingest(activity: RunActivity): void {
      if (activity.type === 'run_started') {
        publish('run:started', activity.sessionId, { provider: activity.provider });
      } else if (activity.type === 'run_event') {
        fromMessage(activity.event);
      } else {
        publish(`session:${activity.action}`, activity.sessionId, {
          title: activity.title ?? null,
          projectPath: activity.projectPath ?? null,
        });
      }
    },

    /** Stored events after `since` (deltas are never stored). `gap` is true when older events were dropped. */
    replay(since: unknown): { events: PluginAgentEvent[]; latestSeq: number; gap: boolean } {
      const after = typeof since === 'number' ? since : Number.parseInt(String(since ?? ''), 10);
      const from = Number.isFinite(after) && after >= 0 ? after : seq;
      const events = buffer.filter((event) => event.seq > from);
      const oldest = buffer[0]?.seq ?? seq + 1;
      return { events, latestSeq: seq, gap: from < seq && from + 1 < oldest };
    },

    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    latestSeq(): number {
      return seq;
    },
  };
}

export type PluginEventService = ReturnType<typeof createPluginEventService>;
