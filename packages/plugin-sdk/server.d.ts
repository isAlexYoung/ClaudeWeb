import type { IncomingMessage, ServerResponse } from 'node:http';

import type {
  PluginAgentEvent,
  PluginAgentEventReplay,
  PluginAgentHookEvent,
  PluginChatOptions,
  PluginChatSendResult,
  PluginClaudeQueryOptions,
  PluginConfigChange,
  PluginNotification,
  PluginPermissionName,
  PluginServerStorageEntry,
  PluginServerStorageListing,
  PluginSessionDetails,
  PluginSessionListParams,
  PluginSessionMessages,
  PluginSessionPage,
} from './index';

export declare class HostApiError extends Error {
  readonly status?: number;
  /** e.g. `PLUGIN_PERMISSION_DENIED`, `PLUGIN_STORAGE_CONFLICT`, `PLUGIN_STORAGE_QUOTA`, `PLUGIN_TOKEN_INVALID`. */
  readonly code?: string;
  readonly details?: unknown;
}

export type HostInfo = {
  pluginName: string;
  hostVersion: string;
  apiVersion: number;
  capabilities: string[];
  permissions: { declared: string[]; granted: PluginPermissionName[]; pending: PluginPermissionName[] };
};

export type HostClient = {
  info(): Promise<HostInfo>;
  /** Requires the `storage:server` permission. */
  storage: {
    list(): Promise<PluginServerStorageListing>;
    get<T = unknown>(key: string): Promise<PluginServerStorageEntry & { value: T | null }>;
    set(key: string, value: unknown, options?: { ifRevision?: number }): Promise<{ key: string; revision: number; updatedAt: number }>;
    delete(key: string, options?: { ifRevision?: number }): Promise<{ key: string; deleted: boolean }>;
  };
  /** `list`/`get` require `sessions:read`; `messages` requires `chat:read`. */
  sessions: {
    list(params?: PluginSessionListParams): Promise<PluginSessionPage>;
    get(sessionId: string): Promise<PluginSessionDetails>;
    messages(sessionId: string, params?: { limit?: number; offset?: number }): Promise<PluginSessionMessages>;
  };
  /** Requires `notifications`: sent through the user's channels (web push, desktop); at most 10 a minute. */
  notifications: {
    send(notification: PluginNotification): Promise<{ sent: true }>;
  };
  /** Requires `chat:write`. A message to a busy session is queued. */
  chat: {
    send(sessionId: string, text: string, options?: PluginChatOptions): Promise<PluginChatSendResult>;
    create(
      projectPath: string,
      text: string,
      options?: PluginChatOptions & { provider?: 'claude' | 'codex' | 'gemini' | 'cursor' },
    ): Promise<PluginChatSendResult & { session: { sessionId: string; projectPath: string; sessionName: string } }>;
    abort(sessionId: string): Promise<{ sessionId: string; aborted: boolean; reason?: 'not-running' }>;
  };
  /** Conversation events (`agent-events-v2`); content needs `chat:read`. */
  events: {
    replay(since?: number): Promise<PluginAgentEventReplay>;
    /** Replays stored events after `since`, then follows live ones until `signal` aborts. */
    stream(options?: { since?: number; signal?: AbortSignal }): AsyncIterable<PluginAgentEvent>;
  };
  /** This plugin's settings (`config-schema-v1`), secrets included. Needs a `configSchema` in the manifest. */
  config: {
    get<T extends Record<string, unknown> = Record<string, unknown>>(): Promise<HostConfig<T>>;
    /** A value sets a setting, `null` resets it to its default (for a secret: removes it). */
    set<T extends Record<string, unknown> = Record<string, unknown>>(values: Partial<Record<keyof T, unknown>>): Promise<HostConfig<T>>;
    /** Follows the user's changes until `signal` aborts. */
    watch(options?: { signal?: AbortSignal }): AsyncIterable<PluginConfigChange & { type: 'config:changed' }>;
  };
  /** Backend services other plugins provide (`services-v1`). */
  services: {
    describe(name: string): Promise<ServiceDescription>;
    /** Calls `method` on the plugin that provides `name` with `server: true`; resolves to its result. */
    call<T = unknown>(name: string, method: string, args?: unknown): Promise<T>;
  };
  /** Requires `claude:query`: one stateless reply, no tools, nothing saved. */
  claude: {
    query(prompt: string, options?: PluginClaudeQueryOptions): Promise<string>;
    stream(prompt: string, options?: PluginClaudeQueryOptions): AsyncIterable<string>;
  };
};

export type HostConfig<T extends Record<string, unknown> = Record<string, unknown>> = {
  /** Current values (defaults filled in), secret settings included. */
  values: T;
  /** Required settings that have no value yet. */
  missingRequired: string[];
  revision: number;
  updatedAt: number | null;
};

export type ServiceDescription =
  | { name: string; available: true; provider: string; version: string; server: boolean; description: string | null }
  | { name: string; available: false; provider: null; version: null; server: false };

/** Who is calling, for a method of `createServiceRequestHandler`. */
export type ServiceCallContext = { caller: string; service: string; method: string };

export type ServiceImplementations = Record<string, Record<string, (args: any, context: ServiceCallContext) => unknown>>;

/**
 * Answers `POST /claudeweb-services/<service>/<method>` (calls from other plugins' backends,
 * forwarded by ClaudeWeb) in a Node `http` server. Resolves false for any other request.
 */
export declare function createServiceRequestHandler(
  services: ServiceImplementations,
  options?: { maxBodyBytes?: number },
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

/** Body of `POST /claude-hooks/<Event>`; `input` is Claude Code's hook input for that event. */
export type AgentHookPayload = {
  event: PluginAgentHookEvent;
  input: Record<string, unknown>;
  toolUseId: string | null;
  sessionId: string | null;
  cwd: string | null;
};

/**
 * Claude Code hook output. For PreToolUse, deny with
 * `{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } }`.
 */
export type AgentHookOutput = {
  continue?: boolean;
  suppressOutput?: boolean;
  stopReason?: string;
  decision?: 'approve' | 'block';
  systemMessage?: string;
  reason?: string;
  hookSpecificOutput?: Record<string, unknown>;
};

/** Body of `POST /claude-tools/<name>`. */
export type AgentToolPayload = { tool: string; input: Record<string, unknown>; sessionId: string | null; cwd: string | null };

/** MCP tool result; a string or any JSON value is also accepted and sent to Claude as text. */
export type AgentToolResult =
  | { content: Array<{ type: 'text'; text: string } | Record<string, unknown>>; isError?: boolean }
  | string
  | unknown;

export type AgentRequestHandlers = {
  hooks?: Partial<Record<PluginAgentHookEvent, (payload: AgentHookPayload) => AgentHookOutput | Promise<AgentHookOutput>>>;
  tools?: Record<string, (input: Record<string, any>, payload: AgentToolPayload) => AgentToolResult | Promise<AgentToolResult>>;
};

/**
 * Answers ClaudeWeb's hook and tool calls in a Node `http` server. Resolves false (without
 * answering) for any other request, so the rest of the server can handle it.
 */
export declare function createAgentRequestHandler(
  handlers: AgentRequestHandlers,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

/** Parses a `text/event-stream` body into `{ event, data }` frames (data is JSON-parsed when possible). */
export declare function readServerSentEvents(body: unknown): AsyncIterable<{ event: string; data: any }>;

/** Defaults to `process.env.CLAUDEWEB_HOST_URL` and `process.env.CLAUDEWEB_PLUGIN_TOKEN`. */
export declare function createHostClient(options?: { url?: string; token?: string; fetch?: typeof fetch }): HostClient;

/** Prints `{"ready":true,"port":<port>}`; ClaudeWeb waits up to 10 seconds for it. */
export declare function reportReady(port: number): void;
