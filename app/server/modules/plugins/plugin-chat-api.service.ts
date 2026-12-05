import fs from 'node:fs';
import os from 'node:os';

import { AppError } from '@/shared/utils.js';

import type { PluginLogService } from './plugin-logs.service.js';

/** Permission modes a plugin may start a turn with; never `bypassPermissions`. */
export const PLUGIN_PERMISSION_MODES = ['default', 'plan', 'acceptEdits'] as const;
const PLUGIN_PROVIDERS = ['claude', 'codex', 'gemini', 'cursor'];
const MAX_MESSAGE_CHARS = 100_000;
const MAX_QUERY_PROMPT_CHARS = 100_000;
const MAX_QUERY_SYSTEM_PROMPT_CHARS = 16_000;
/** `claude.query` calls one plugin may have running at once. */
const MAX_CONCURRENT_QUERIES = 2;

/** How much one plugin used `claude.query` since the server started (shown in its details). */
export type PluginQueryUsage = { calls: number; failures: number; refused: number; lastAt: number | null; running: number };

type RecentSessionsPage = {
  conversations: Array<{ sessionId: string } & Record<string, unknown>>;
  total: number;
  hasMore: boolean;
};

/** The host functions the plugin chat API is built on, injected so tests can fake them. */
export type PluginChatApiDependencies = {
  listRecentSessions(limit: number, offset: number, query: Record<string, unknown>): RecentSessionsPage;
  getSessionDetails(sessionId: string): Record<string, unknown> & { sessionId: string };
  fetchHistory(sessionId: string, options: { limit: number | null; offset: number }): Promise<Record<string, unknown>>;
  createAppSession(provider: string, projectPath: string, initialMessage: string): { sessionId: string } & Record<string, unknown>;
  isSessionBusy(sessionId: string): boolean;
  /** Starts a turn; resolves when the run settles. */
  runTurn(input: { sessionId: string; userId: number | null; content: string; options: Record<string, unknown> }): Promise<{ started: boolean; error: string | null }>;
  queueTurn(userId: number, sessionId: string, message: { content: string; options: Record<string, unknown>; attachments: unknown[] }): boolean;
  abortRun(sessionId: string): Promise<boolean | null>;
  ownerUserId(): number | null;
  streamQuery(input: { prompt: string; cwd: string; model: string; effort: string; controller: AbortController; systemPrompt?: string }): AsyncGenerator<string>;
  logs: PluginLogService;
};

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(readString(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function readChoice<T extends string>(value: unknown, choices: readonly T[], field: string): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && (choices as readonly string[]).includes(value)) return value as T;
  throw new AppError(`${field} must be one of: ${choices.join(', ')}`, { code: 'INVALID_PLUGIN_REQUEST', statusCode: 400 });
}

function requireText(value: unknown, field: string, max: number): string {
  const text = readString(value);
  if (!text.trim()) throw new AppError(`${field} is required`, { code: 'INVALID_PLUGIN_REQUEST', statusCode: 400 });
  if (text.length > max) throw new AppError(`${field} must be at most ${max} characters`, { code: 'INVALID_PLUGIN_REQUEST', statusCode: 413 });
  return text;
}

function requireSessionId(value: unknown): string {
  const sessionId = readString(value).trim();
  if (!sessionId || sessionId.length > 200) {
    throw new AppError('sessionId is required', { code: 'INVALID_PLUGIN_REQUEST', statusCode: 400 });
  }
  return sessionId;
}

/**
 * Sessions, chat and one-off Claude queries for plugins (`sessions:read`,
 * `chat:read`, `chat:write`, `claude:query`). Callers check the grant first; this
 * service only validates input and acts as the app's single user.
 */
export function createPluginChatApi(dependencies: PluginChatApiDependencies) {
  const runningQueries = new Map<string, number>();
  const queryUsage = new Map<string, Omit<PluginQueryUsage, 'running'>>();
  const usageOf = (pluginName: string) => {
    let usage = queryUsage.get(pluginName);
    if (!usage) {
      usage = { calls: 0, failures: 0, refused: 0, lastAt: null };
      queryUsage.set(pluginName, usage);
    }
    return usage;
  };

  function turnOptions(body: Record<string, unknown>): Record<string, unknown> {
    const permissionMode = readChoice(body.permissionMode, PLUGIN_PERMISSION_MODES, 'permissionMode');
    const model = readString(body.model).trim();
    return {
      ...(permissionMode && permissionMode !== 'default' ? { permissionMode } : {}),
      ...(model && model.length <= 256 ? { model } : {}),
    };
  }

  function startTurn(pluginName: string, sessionId: string, content: string, options: Record<string, unknown>) {
    const userId = dependencies.ownerUserId();
    if (dependencies.isSessionBusy(sessionId)) {
      if (userId === null || !dependencies.queueTurn(userId, sessionId, { content, options, attachments: [] })) {
        throw new AppError('The session is busy and the message could not be queued', { code: 'SESSION_BUSY', statusCode: 409 });
      }
      dependencies.logs.append(pluginName, 'host', `Queued a message for busy session ${sessionId}`, 'info');
      return { sessionId, status: 'queued' as const };
    }
    void dependencies.runTurn({ sessionId, userId, content, options }).then((result) => {
      if (!result.started || result.error) {
        dependencies.logs.append(pluginName, 'host', `Message to ${sessionId} did not run: ${result.error ?? 'not started'}`, 'warn');
      }
    }).catch((error) => {
      dependencies.logs.append(pluginName, 'host', `Message to ${sessionId} failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
    });
    dependencies.logs.append(pluginName, 'host', `Started a turn in session ${sessionId}`, 'info');
    return { sessionId, status: 'started' as const };
  }

  return {
    listSessions(query: Record<string, unknown>) {
      const limit = readInteger(query.limit, 50, 1, 200);
      const offset = readInteger(query.offset, 0, 0, 1_000_000);
      const page = dependencies.listRecentSessions(limit, offset, {
        status: readChoice(query.status, ['active', 'archived', 'all'] as const, 'status'),
        sort: readChoice(query.sort, ['activity', 'created', 'name'] as const, 'sort'),
        order: readChoice(query.order, ['asc', 'desc'] as const, 'order'),
        ...(query.sinceDays !== undefined ? { sinceDays: readInteger(query.sinceDays, 30, 1, 3650) } : {}),
      });
      return {
        ...page,
        conversations: page.conversations.map((session) => ({ ...session, isRunning: dependencies.isSessionBusy(session.sessionId) })),
      };
    },

    getSession(sessionIdInput: unknown) {
      const sessionId = requireSessionId(sessionIdInput);
      return { ...dependencies.getSessionDetails(sessionId), isRunning: dependencies.isSessionBusy(sessionId) };
    },

    /** Newest-first paging like the app's own transcript loader: `offset` counts back from the latest message. */
    getMessages(sessionIdInput: unknown, query: Record<string, unknown>) {
      const sessionId = requireSessionId(sessionIdInput);
      return dependencies.fetchHistory(sessionId, {
        limit: readInteger(query.limit, 50, 1, 500),
        offset: readInteger(query.offset, 0, 0, 1_000_000),
      });
    },

    send(pluginName: string, body: Record<string, unknown>) {
      const sessionId = requireSessionId(body.sessionId);
      const content = requireText(body.text, 'text', MAX_MESSAGE_CHARS);
      dependencies.getSessionDetails(sessionId);
      return startTurn(pluginName, sessionId, content, turnOptions(body));
    },

    create(pluginName: string, body: Record<string, unknown>) {
      const projectPath = requireText(body.projectPath, 'projectPath', 4096).trim();
      let isDirectory = false;
      try { isDirectory = fs.statSync(projectPath).isDirectory(); } catch { isDirectory = false; }
      if (!isDirectory) throw new AppError('projectPath must be an existing folder', { code: 'INVALID_PLUGIN_REQUEST', statusCode: 400 });
      const content = requireText(body.text, 'text', MAX_MESSAGE_CHARS);
      const provider = readChoice(body.provider, PLUGIN_PROVIDERS, 'provider') ?? 'claude';
      const options = turnOptions(body);
      const created = dependencies.createAppSession(provider, projectPath, content);
      dependencies.logs.append(pluginName, 'host', `Created session ${created.sessionId}`, 'info');
      return { ...startTurn(pluginName, created.sessionId, content, options), session: created };
    },

    async abort(pluginName: string, sessionIdInput: unknown) {
      const sessionId = requireSessionId(sessionIdInput);
      const result = await dependencies.abortRun(sessionId);
      if (result === null) return { sessionId, aborted: false, reason: 'not-running' };
      dependencies.logs.append(pluginName, 'host', `Stopped the run in session ${sessionId}`, 'info');
      return { sessionId, aborted: result };
    },

    /**
     * One stateless Claude reply, streamed as text chunks: no tools, no
     * transcript, nothing saved. Each call is written to the plugin's log.
     */
    async *query(pluginName: string, body: Record<string, unknown>, controller: AbortController): AsyncGenerator<string> {
      const prompt = requireText(body.prompt, 'prompt', MAX_QUERY_PROMPT_CHARS);
      const systemPrompt = readString(body.systemPrompt);
      if (systemPrompt.length > MAX_QUERY_SYSTEM_PROMPT_CHARS) {
        throw new AppError(`systemPrompt must be at most ${MAX_QUERY_SYSTEM_PROMPT_CHARS} characters`, { code: 'INVALID_PLUGIN_REQUEST', statusCode: 413 });
      }
      const running = runningQueries.get(pluginName) ?? 0;
      if (running >= MAX_CONCURRENT_QUERIES) {
        usageOf(pluginName).refused += 1;
        throw new AppError(`At most ${MAX_CONCURRENT_QUERIES} Claude queries may run at once per plugin`, { code: 'PLUGIN_QUERY_LIMIT', statusCode: 429 });
      }
      const model = readString(body.model).trim().slice(0, 256) || 'default';
      const effort = readChoice(body.effort, ['low', 'medium', 'high', 'xhigh', 'max'] as const, 'effort') ?? 'medium';
      runningQueries.set(pluginName, running + 1);
      const usage = usageOf(pluginName);
      usage.calls += 1;
      usage.lastAt = Date.now();
      dependencies.logs.append(pluginName, 'host', `claude.query (${model}, ${prompt.length} chars)`, 'info');
      try {
        yield* dependencies.streamQuery({
          prompt,
          cwd: os.homedir(),
          model,
          effort,
          controller,
          ...(systemPrompt.trim() ? { systemPrompt } : {}),
        });
      } catch (error) {
        // A call the plugin cancelled is not a failure.
        if (!controller.signal.aborted) usage.failures += 1;
        throw error;
      } finally {
        const left = (runningQueries.get(pluginName) ?? 1) - 1;
        if (left > 0) runningQueries.set(pluginName, left);
        else runningQueries.delete(pluginName);
      }
    },

    /** Calls, failures and refusals (concurrency limit) since the server started, plus calls running now. */
    queryUsage(pluginName: string): PluginQueryUsage {
      const usage = queryUsage.get(pluginName) ?? { calls: 0, failures: 0, refused: 0, lastAt: null };
      return { ...usage, running: runningQueries.get(pluginName) ?? 0 };
    },

    /** Forgets a plugin's counts (uninstall). */
    resetQueryUsage(pluginName: string): void {
      queryUsage.delete(pluginName);
    },
  };
}

export type PluginChatApi = ReturnType<typeof createPluginChatApi>;
