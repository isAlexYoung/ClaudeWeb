/**
 * ClaudeWeb Plugin SDK — TypeScript declarations (plugin API v3).
 *
 * Use it from the `@claudeweb/plugin-sdk` package (`import type { PluginHostApi } from '@claudeweb/plugin-sdk'`)
 * or copy this file into your plugin repository. Zero runtime dependencies.
 *
 * Host contract version: apiVersion = 3. Everything from v2 is unchanged; v3 only adds members.
 * Check `host.apiVersion >= 3` or `host.capabilities.has('storage-server-v1')` before using v3 APIs.
 */

export type PluginSlot = 'tab' | 'background' | 'overlay' | 'settings';

export type PluginFontTarget = 'ui' | 'chat';

export type PluginFontFallback = 'serif' | 'sans-serif' | 'monospace' | 'system-ui';

export type PluginFontStyle = 'normal' | 'italic' | 'oblique';

export type PluginFontDisplay = 'auto' | 'block' | 'swap' | 'fallback' | 'optional';

export type PluginFontFaceSpec = {
  /** Relative path to a `.woff2`, `.woff`, `.ttf`, or `.otf` file inside the plugin directory (or `blob:` / plugin media URL for runtime registration). */
  src: string;
  /** CSS `font-weight` descriptor (e.g. `"400"`, `"700"`, or variable range `"100 900"`). Defaults to `"400"`. */
  weight?: string | number;
  /** CSS `font-style` descriptor. Defaults to `"normal"`. */
  style?: PluginFontStyle;
  /** Optional CSS `unicode-range` descriptor (e.g. `"U+4E00-9FFF"`). */
  unicodeRange?: string;
  /** CSS `font-display` descriptor. Defaults to `"swap"`. */
  display?: PluginFontDisplay;
};

export type PluginFontManifestEntry = {
  /** Unique font identifier within this plugin (`^[a-zA-Z0-9_-]{1,64}$`). */
  id: string;
  /** Display label shown in Settings -> Appearance -> Fonts. */
  label: string;
  /** CSS `font-family` name registered via the browser `FontFace` API. */
  family: string;
  /** Dropdowns where this font should appear (`["ui", "chat"]` by default). */
  targets?: PluginFontTarget[];
  /** Generic fallback family appended after the plugin font (`"serif"` when chat-only, otherwise `"sans-serif"`). */
  fallback?: PluginFontFallback;
  /** One or more font face files (`.woff2`, `.woff`, `.ttf`, `.otf`) bundled in the plugin repository. */
  faces: PluginFontFaceSpec[];
};

export type PluginFontRegistration = PluginFontManifestEntry;

export type PluginPanelMode = 'drawer' | 'modal';

export type PluginPanelConfig = {
  title?: string;
  mode?: PluginPanelMode;
  width?: number;
};

export type PluginBuildMode = 'auto' | 'prebuilt';

export type PluginBuildConfig = {
  /**
   * - `"auto"` (default): runs `npm ci --ignore-scripts` (or `npm install --ignore-scripts`)
   *   and `npm run build` when `package.json` is present.
   * - `"prebuilt"`: skips install & build when declared artifacts exist and pass `integrity`.
   */
  mode?: PluginBuildMode;
  /** Map of relative artifact paths (e.g. `"dist/index.js"`) to `"sha256-<hex|base64>"` digests. */
  integrity?: Record<string, string>;
};

/** Permissions the host enforces (granted by the user in Settings > Extensions > Details). */
export type PluginPermissionName =
  | 'storage:server'
  | 'notifications'
  | 'sessions:read'
  | 'chat:read'
  | 'chat:write'
  | 'claude:query'
  | 'claude:plugin'
  | 'agent:hooks'
  | 'agent:tools';

/** API v3: host places a plugin can add UI to (`contributes.views[].slot`). */
export type PluginViewSlotName =
  | 'inspector.section'
  | 'sidebar.section'
  | 'sidebar.session.action'
  | 'header.action'
  | 'composer.action'
  | 'composer.dock'
  | 'message.action'
  | 'tool.view'
  | 'markdown.fence'
  | 'settings.section';

/** A `when` clause over isMobile, hasProject, hasSession, isRunning, themeMode and locale, e.g. `hasProject && themeMode == dark`. */
export type PluginWhenClause = string;

export type PluginThemeTokenName =
  | '--background' | '--foreground' | '--card' | '--card-foreground' | '--popover' | '--popover-foreground'
  | '--primary' | '--primary-foreground' | '--secondary' | '--secondary-foreground' | '--muted' | '--muted-foreground'
  | '--accent' | '--accent-foreground' | '--destructive' | '--destructive-foreground' | '--border' | '--input' | '--ring'
  | '--radius'
  | '--workspace-sidebar' | '--workspace-panel' | '--workspace-bubble' | '--workspace-hover' | '--workspace-line';

/**
 * API v3 `manifest.contributes`. Titles and labels may be `%key%` placeholders resolved
 * from `locales/<code>.json` (`{ "strings": { "key": "Text" } }`), falling back to `en`.
 */
export type PluginManifestContributes = {
  views?: Array<{
    /** Key of the implementation in the entry module's `views` export. */
    id: string;
    slot: PluginViewSlotName;
    /** Required for `tool.view` (tool name) and `markdown.fence` (fence language). */
    key?: string;
    title?: string;
    /** Relative path to an image inside the plugin. */
    icon?: string;
    when?: PluginWhenClause;
    /** Lower comes first; default 100. */
    order?: number;
  }>;
  commands?: Array<{ id: string; title: string; category?: string; icon?: string; when?: PluginWhenClause }>;
  /** `mod` is Cmd on macOS and Ctrl elsewhere. ClaudeWeb's own shortcuts always win; users can rebind in Settings. */
  keybindings?: Array<{ command: string; key: string; mac?: string; when?: PluginWhenClause }>;
  /** Zero-code theme variants: HSL triplets (`30 20% 98%`), a length for `--radius`, hex for `--workspace-*`. */
  themes?: Array<{ id: string; label: string; base: 'warm' | 'light' | 'dark'; tokens: Partial<Record<PluginThemeTokenName, string>> }>;
  /**
   * `agent-tools-v1` (needs `agent:tools` and `server`): MCP tools Claude can call, served by the host as
   * `mcp__claudeweb-plugin-<plugin>__<tool>` and forwarded to the backend as `POST /claude-tools/<tool>`.
   */
  tools?: PluginToolDeclaration[];
  /** `claude-plugin-v1` (needs `claude:plugin`): up to 4 KiB added to the system prompt of every chat turn. */
  systemPromptAppend?: string;
};

export type PluginAgentHookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'UserPromptSubmit'
  | 'SessionStart'
  | 'Stop'
  | 'SubagentStop'
  | 'PreCompact'
  | 'Notification';

export type PluginAgentHookDeclaration = {
  event: PluginAgentHookEvent;
  /** Tool name pattern for the tool events, e.g. `"Bash"` or `"Edit|Write"`. */
  matcher?: string;
  /** 100-30000, default 5000. */
  timeoutMs?: number;
  /** What happens when the backend fails or times out. `deny` blocks the tool call (PreToolUse) or the prompt (UserPromptSubmit). Default `allow`. */
  onError?: 'allow' | 'deny';
};

export type PluginToolDeclaration = {
  /** 1-64 letters, digits, `_` or `-`. */
  name: string;
  description: string;
  /** JSON Schema with `"type": "object"` (default: no parameters). */
  inputSchema?: Record<string, unknown>;
};

export type PluginManifestV2 = {
  $schema?: string;
  manifestVersion: 2;
  minPluginApi?: number;
  requiredCapabilities?: string[];
  name: string;
  displayName: string;
  version: string;
  description?: string;
  author?: string;
  icon?: string;
  type?: 'module' | 'react';
  slot?: PluginSlot | null;
  slots?: PluginSlot[];
  /** Declarative custom fonts contributed to Settings -> Appearance -> Fonts (`fonts-v1`). */
  fonts?: PluginFontManifestEntry[];
  panel?: PluginPanelConfig;
  publicAppearance?: boolean;
  /** Required when any UI slot is declared; optional for pure declarative font-pack plugins. */
  entry?: string | null;
  server?: string | null;
  build?: PluginBuildConfig;
  /**
   * Enforced permission names ({@link PluginPermissionName}) are granted by the user and checked on the server.
   * Any other string (e.g. `"media"`) is shown to the user as information only.
   */
  permissions?: Array<PluginPermissionName | (string & {})>;
  /** API v3: UI extension points. Set `"minPluginApi": 3` when using them. */
  contributes?: PluginManifestContributes;
  /**
   * API v3 (`claude-plugin-v1`, needs `claude:plugin`): a native Claude Code plugin folder inside this
   * plugin (with `.claude-plugin/plugin.json`). Its commands, skills, agents, hooks and MCP servers load
   * into every chat turn; its commands appear in the slash menu as `/<name>:<command>`.
   * With `scope: "projects"` (`claude-plugin-scope-v1`) every agent contribution of the plugin waits
   * until the user turns it on for a project.
   */
  claudePlugin?: string | { path: string; scope?: 'global' | 'projects' };
  /**
   * API v3 (`agent-hooks-v1`, needs `agent:hooks` and `server`): Claude Code hooks forwarded to the
   * backend as `POST /claude-hooks/<Event>`; the response is the hook output (`{}` to do nothing).
   */
  agentHooks?: PluginAgentHookDeclaration[];
  /**
   * API v3 (`config-schema-v1`): settings ClaudeWeb shows as a form (Extension details > Settings).
   * A JSON Schema subset: `{ "type": "object", "properties": { ... }, "required": [...] }`.
   */
  configSchema?: PluginConfigSchemaDeclaration;
  /** API v3 (`services-v1`): services this plugin offers other plugins (a bare name is a page service versioned like the plugin). */
  provides?: Array<string | PluginProvidedServiceDeclaration>;
  /** API v3: other plugins this one needs, as npm-style semver ranges (`{ "quote-service": "^1.2.0" }`). */
  dependencies?: Record<string, string>;
  [unknownFutureField: string]: unknown;
};

/** One setting in `configSchema.properties`. */
export type PluginConfigProperty = {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  title?: string;
  description?: string;
  default?: unknown;
  enum?: Array<string | number>;
  minimum?: number;
  maximum?: number;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: 'uri' | 'email' | 'color' | 'date';
  /** `array` settings pick several values from `items.enum`. */
  items?: { type: 'string' | 'number' | 'integer'; enum: Array<string | number> };
  maxItems?: number;
  /** `object` settings: one level of scalar properties. */
  properties?: Record<string, PluginConfigProperty>;
  required?: string[];
  /** Top-level strings only: kept on the server, readable by the plugin's backend only, never sent to the page. */
  'x-secret'?: boolean;
  'x-widget'?: 'color' | 'slider' | 'textarea' | 'password' | 'file';
  /** Prefix of `<prefix>.title` / `<prefix>.description` in `locales/<code>.json`. */
  'x-i18n'?: string;
};

export type PluginConfigSchemaDeclaration = {
  type: 'object';
  title?: string;
  description?: string;
  properties: Record<string, PluginConfigProperty>;
  required?: string[];
};

export type PluginProvidedServiceDeclaration = {
  /** 1-64 letters, digits, `.`, `_` or `-`; one provider per name. */
  name: string;
  /** Semver version of the service's interface (default: the plugin's version). */
  version?: string;
  description?: string;
  /** Other plugins' backends call it through ClaudeWeb (`POST /claudeweb-services/<name>/<method>`); needs `server`. */
  server?: boolean;
  /** Largest call body ClaudeWeb forwards (default 64 KiB, at most 1 MiB). */
  maxRequestBytes?: number;
};

/** Settings as the page sees them: secret values are never included. */
export type PluginPublicConfig<T extends Record<string, unknown> = Record<string, unknown>> = {
  values: Partial<T>;
  /** For each secret setting, whether it has a value. */
  secrets: Record<string, boolean>;
  missingRequired: string[];
  revision: number;
  updatedAt: number | null;
  schema: { title: string | null; description: string | null; fields: Array<{ key: string; type: string; required: boolean; secret: boolean }> };
};

export type PluginConfigChange = { revision: number; keys: string[] };

/** Manifest for plugins that use API v3 features. Identical to v2 apart from the version markers. */
export type PluginManifestV3 = Omit<PluginManifestV2, 'manifestVersion' | 'minPluginApi'> & {
  manifestVersion: 3;
  minPluginApi?: number;
};

export type PluginManifest = PluginManifestV2 | PluginManifestV3;

export type PluginServerStorageEntry = {
  key: string;
  exists: boolean;
  value: unknown;
  /** Per-key revision; 0 when the key does not exist. Pass it back as `ifRevision` for optimistic locking. */
  revision: number;
  updatedAt: number | null;
};

export type PluginServerStorageListing = {
  revision: number;
  totalBytes: number;
  maxTotalBytes: number;
  keys: Array<{ key: string; revision: number; updatedAt: number; bytes: number }>;
};

export type PluginServerStorageChange = {
  key: string;
  /** 0 when the key was deleted. */
  revision: number;
  deleted: boolean;
};

export type PluginAgentRunState =
  | 'idle'
  | 'thinking'
  | 'streaming'
  | 'tool_use'
  | 'waiting_approval'
  | 'completed'
  | 'cancelled'
  | 'error';

export type PluginAgentRunSnapshot = {
  sessionId: string;
  turnId: string;
  runId: string;
  state: PluginAgentRunState;
  toolName?: string;
  isFocusedSession: boolean;
  updatedAt: number;
};

export type PluginHostEvent =
  | {
      type: 'agent:state';
      seq: number;
      timestamp: number;
      sessionId: string;
      turnId: string;
      runId: string;
      state: PluginAgentRunState;
      toolName?: string;
      isFocusedSession: boolean;
    }
  | {
      type: 'chat:user-sent';
      seq: number;
      timestamp: number;
      sessionId: string;
      turnId: string;
    }
  | {
      type: 'chat:turn-finished';
      seq: number;
      timestamp: number;
      sessionId: string;
      turnId: string;
      runId: string;
      outcome: 'completed' | 'cancelled' | 'error';
    }
  | {
      type: 'sudo:requested';
      seq: number;
      timestamp: number;
      active: boolean;
      requestId?: string;
    }
  | {
      type: 'connection:status';
      seq: number;
      timestamp: number;
      status: 'connecting' | 'connected' | 'disconnected';
      reconnected?: boolean;
    };

/**
 * API v3 (`agent-events-v2`): what happens in every session, from the server, in order
 * (`seq` is global; `chat:delta` is live only and carries the last stored `seq`).
 * Without `chat:read` the content events (`chat:*`) are not delivered and `input`,
 * `output`, `summary` and `description` are left out; session titles and project
 * paths need `sessions:read` or `chat:read`.
 */
export type PluginAgentEvent = { seq: number; timestamp: number; sessionId: string } & (
  | { type: 'run:started'; provider: string }
  | { type: 'run:finished'; outcome: 'completed' | 'cancelled' | 'error'; exitCode: number | null }
  | { type: 'chat:message'; messageId: string; role: 'user' | 'assistant'; text: string }
  | { type: 'chat:delta'; text: string }
  | { type: 'chat:error'; message: string }
  | { type: 'tool:started'; toolId: string; toolName: string; input?: unknown }
  | { type: 'tool:finished'; toolId: string; toolName: string | null; isError: boolean; durationMs: number | null; output?: string }
  | { type: 'permission:requested'; requestId: string | null; toolName: string | null; input?: unknown }
  | { type: 'permission:resolved'; requestId: string | null; outcome: 'resolved' | 'cancelled' }
  | {
      type: 'task:updated';
      taskId: string | null;
      toolUseId: string | null;
      event: string | null;
      status: string | null;
      summary?: string | null;
      description?: string | null;
    }
  | {
      type: 'session:created' | 'session:renamed' | 'session:deleted' | 'session:archived';
      title?: string | null;
      projectPath?: string | null;
    }
  | {
      /** `cron-events-v1`: the session's scheduled jobs (cron jobs and wake-ups) after each change. */
      type: 'cron:changed';
      crons: PluginSessionCron[];
    }
);

/** A job a session scheduled for itself; `prompt` and `reason` need `chat:read`. */
export type PluginSessionCron = {
  id: string;
  kind: 'cron' | 'wakeup';
  schedule: string;
  humanSchedule: string | null;
  recurring: boolean;
  nextFireAt: number | null;
  expiresAt: number | null;
  prompt?: string;
  reason?: string;
};

export type PluginAgentEventReplay = {
  events: PluginAgentEvent[];
  latestSeq: number;
  /** True when events after `since` were already dropped from the host's buffer (it keeps the last 1000). */
  gap: boolean;
};

export type PluginSessionSummary = {
  sessionId: string;
  provider: string;
  projectId: string | null;
  projectDisplayName: string | null;
  sessionTitle: string;
  lastActivity: string | null;
  createdAt: string | null;
  isArchived: boolean;
  isRunning: boolean;
};

export type PluginSessionPage = { conversations: PluginSessionSummary[]; total: number; hasMore: boolean };

export type PluginSessionListParams = {
  limit?: number;
  offset?: number;
  status?: 'active' | 'archived' | 'all';
  sort?: 'activity' | 'created' | 'name';
  order?: 'asc' | 'desc';
  sinceDays?: number;
};

export type PluginSessionDetails = {
  sessionId: string;
  provider: string;
  summary: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isArchived: boolean;
  isRunning: boolean;
  project: { projectId: string; path: string; displayName: string } | null;
};

/** One transcript row as ClaudeWeb stores it (`kind`: text, tool_use, tool_result, thinking, ...). */
export type PluginTranscriptMessage = {
  id: string;
  sessionId: string;
  timestamp: string;
  kind: string;
  role?: 'user' | 'assistant';
  content?: string;
  toolName?: string;
  toolInput?: unknown;
  toolId?: string;
  toolResult?: { content?: string; isError?: boolean };
  [field: string]: unknown;
};

/** `offset` counts back from the newest message, like ClaudeWeb's own transcript loader. */
export type PluginSessionMessages = {
  messages: PluginTranscriptMessage[];
  total: number;
  hasMore: boolean;
  offset: number;
  limit: number | null;
};

/** Never `bypassPermissions`: tool calls still ask the user unless their settings allow them. */
export type PluginChatOptions = { permissionMode?: 'default' | 'plan' | 'acceptEdits'; model?: string };

/** `queued`: the session was busy; the message goes when it is idle, like a message typed while Claude works. */
export type PluginChatSendResult = { sessionId: string; status: 'started' | 'queued' };

export type PluginClaudeQueryOptions = {
  /** Replaces the default system prompt for this query. */
  systemPrompt?: string;
  /** A model id or alias; the user's default when omitted. */
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  signal?: AbortSignal;
};

/** Every event `host.events.on` can deliver. */
export type PluginAnyEvent = PluginHostEvent | PluginAgentEvent;

export type PluginHostContext = {
  theme: 'dark' | 'light';
  themeMode: 'warm' | 'light' | 'dark';
  locale: string;
  route: 'workspace' | 'scheduled-tasks' | 'plugins' | 'settings';
  project: { name: string; path: string } | null;
  session: { id: string; title: string } | null;
  reducedMotion: boolean;
  isMobile: boolean;
  /** API v3: text direction of the interface language. */
  dir?: 'ltr' | 'rtl';
};

export type PluginWallpaperSurfaceVars = {
  scope: 'none' | 'chat' | 'workspace';
  /** Glass opacity in [0.06, 0.95]. Recommended DSH-style range: 0.25–0.45. */
  surfaceOpacity: number;
  /** Frosted glass blur radius in px [0, 40]. Recommended: 18–24. */
  glassBlurPx: number;
  /**
   * Adaptive glass & text ink tone:
   * - `'dark'`: luminous light text + smoked dark glass (ideal for dark/vivid photo & video wallpapers)
   * - `'light'`: crisp dark text + bright frosted glass (ideal for pastel/warm light wallpapers)
   * - `'auto'` (default): follows ClaudeWeb's current theme
   */
  tone?: 'auto' | 'dark' | 'light';
};

export type PublicAppearanceSlot = {
  mediaType: 'none' | 'gradient' | 'image' | 'video';
  cssGradient?: string;
  mediaHash?: string;
  mediaMime?: string;
  posterHash?: string;
  posterMime?: string;
  fit: 'cover' | 'contain' | 'center';
  positionX: number;
  positionY: number;
  blurPx: number;
  scrimOpacity: number;
  scrimMode: 'auto' | 'light' | 'dark';
  cardOpacity: number;
  videoPlaybackRate?: number;
};

export type PublicAppearanceState = {
  schema: 1;
  enabled: boolean;
  revision: string;
  mode: 'single' | 'per-theme';
  slots: Partial<Record<'default' | 'warm' | 'light' | 'dark', PublicAppearanceSlot>>;
};

export type PluginHostApi = {
  readonly pluginName: string;
  readonly hostVersion: string;
  readonly apiVersion: number;
  readonly capabilities: ReadonlySet<string>;
  readonly signal: AbortSignal;
  readonly context: PluginHostContext;
  onContextChange: (cb: (ctx: PluginHostContext) => void) => () => void;
  events: {
    /** Browser-side run states (`agent:*`, `chat:user-sent`, ...) and, with `agent-events-v2`, server events ({@link PluginAgentEvent}). */
    on: <T extends PluginAnyEvent['type']>(
      type: T,
      cb: (event: Extract<PluginAnyEvent, { type: T }>) => void,
    ) => () => void;
    getSnapshot: () => {
      connection: 'connecting' | 'connected' | 'disconnected';
      activeRuns: PluginAgentRunSnapshot[];
    };
    /** API v3 (`agent-events-v2`): stored server events after `since`, e.g. to catch up after a reload. */
    replay?: (since?: number) => Promise<PluginAgentEventReplay>;
  };
  rpc: <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;
  rpcRaw: (
    method: string,
    path: string,
    init?: { body?: BodyInit | null; headers?: Record<string, string>; signal?: AbortSignal },
  ) => Promise<Response>;
  media: {
    createUrl: (path: string, ttlMs?: number) => Promise<{ url: string; expiresAt: number }>;
  };
  assets: {
    fetch: (relativePath: string) => Promise<Response>;
  };
  ws: {
    connect: () => WebSocket;
  };
  style: {
    set: (id: string, cssText: string) => void;
    remove: (id: string) => void;
    clearAll: () => void;
  };
  /** Dynamically registers custom fonts into Settings -> Appearance -> Fonts (`fonts-v1`), auto-cleaned on deactivate. */
  fonts: {
    register: (font: PluginFontRegistration) => () => void;
    unregister: (id: string) => void;
    clearAll: () => void;
  };
  /** Provided ONLY to the single currently active `background` plugin. */
  surface?: {
    setWallpaperVars: (vars: PluginWallpaperSurfaceVars) => void;
    clear: () => void;
  };
  /** API v3: what the user granted. Enforced on the server for browser and backend calls alike. */
  permissions?: {
    readonly declared: readonly string[];
    readonly granted: readonly PluginPermissionName[];
    readonly pending: readonly PluginPermissionName[];
    has: (permission: PluginPermissionName) => boolean;
  };
  storage: {
    /** Browser-local storage (this device only). */
    get: <T = unknown>(key: string) => T | null;
    set: (key: string, value: unknown) => void;
    remove: (key: string) => void;
    /**
     * API v3, present ONLY when `storage:server` is granted: a key-value store on the server, shared by
     * every device and by the plugin backend. Keys: 1-128 chars of `A-Z a-z 0-9 . _ : / -`.
     * Limits: 256 KiB per value, 10 MiB per plugin. A stale `ifRevision` rejects with `code: 'PLUGIN_STORAGE_CONFLICT'`.
     */
    server?: {
      list: () => Promise<PluginServerStorageListing>;
      get: <T = unknown>(key: string) => Promise<PluginServerStorageEntry & { value: T | null }>;
      set: (key: string, value: unknown, options?: { ifRevision?: number }) => Promise<{ key: string; revision: number; updatedAt: number }>;
      delete: (key: string, options?: { ifRevision?: number }) => Promise<{ key: string; deleted: boolean }>;
      /** Changes made by any device or by the backend. Unsubscribes automatically on deactivate. */
      onChange: (cb: (change: PluginServerStorageChange) => void) => () => void;
    };
  };
  /** API v3: writes a line to this plugin's log (Settings > Extensions > Details > Logs). */
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  /** Provided ONLY when the plugin declares `"publicAppearance": true`. */
  publicAppearance?: {
    uploadMedia: (
      data: Blob | ArrayBuffer | Uint8Array,
      contentType?: string,
    ) => Promise<{ hash: string; mimeType: string; bytes: number }>;
    publish: (payload: {
      enabled: boolean;
      mode: 'single' | 'per-theme';
      slots: Partial<Record<'default' | 'warm' | 'light' | 'dark', PublicAppearanceSlot>>;
    }) => Promise<{ appearance: PublicAppearanceState }>;
    clear: () => Promise<void>;
  };
  ui: {
    closePanel: () => void;
    notify: (message: string, tone?: 'info' | 'success' | 'error') => void;
    setPanelDirty?: (dirty: boolean) => void;
  };
  /** API v3 (`commands-v1`): handlers for the commands declared in `contributes.commands`. */
  commands?: {
    register: (id: string, handler: (args?: unknown) => void | Promise<void>) => () => void;
    execute: (id: string, args?: unknown) => Promise<void>;
  };
  /** API v3 (`i18n-v1`): strings from the plugin's `locales/<code>.json`, in the interface language. */
  i18n?: {
    readonly language: string;
    readonly dir: 'ltr' | 'rtl';
    /** Looks `key` up in the interface language, then `en`; `{{name}}` is replaced from `vars`. */
    t: (key: string, vars?: Record<string, string | number>) => string;
  };
  /** API v3 (`themes-v1`): read and override the host's design tokens. Overrides end when the plugin stops. */
  theme?: {
    tokens: () => Record<string, string>;
    override: (tokens: Partial<Record<PluginThemeTokenName, string>>) => () => void;
    clear: () => void;
  };
  /** API v3 (`sessions-v1`): present with `sessions:read` or `chat:read`; `messages` needs `chat:read`. */
  sessions?: {
    list: (params?: PluginSessionListParams) => Promise<PluginSessionPage>;
    get: (sessionId: string) => Promise<PluginSessionDetails>;
    messages: (sessionId: string, params?: { limit?: number; offset?: number }) => Promise<PluginSessionMessages>;
  };
  /** API v3 (`chat-api-v1`): present with `chat:write`. Turns run as the user, visible in the app like any other. */
  chat?: {
    send: (sessionId: string, text: string, options?: PluginChatOptions) => Promise<PluginChatSendResult>;
    create: (
      projectPath: string,
      text: string,
      options?: PluginChatOptions & { provider?: 'claude' | 'codex' | 'gemini' | 'cursor' },
    ) => Promise<PluginChatSendResult & { session: { sessionId: string; projectPath: string; sessionName: string } }>;
    abort: (sessionId: string) => Promise<{ sessionId: string; aborted: boolean; reason?: 'not-running' }>;
  };
  /** API v3 (`claude-query-v1`): present with `claude:query`. One stateless reply: no tools, no transcript. */
  claude?: {
    query: (prompt: string, options?: PluginClaudeQueryOptions) => Promise<string>;
    stream: (prompt: string, options?: PluginClaudeQueryOptions) => AsyncIterable<string>;
  };
  /**
   * API v3 (`notifications-v1`): present with `notifications`. Sent through the channels the user turned
   * on (web push, desktop), titled with the plugin's name; at most 10 a minute (`429 PLUGIN_NOTIFICATION_LIMIT`).
   */
  notifications?: {
    send: (notification: PluginNotification) => Promise<{ sent: true }>;
  };
  /**
   * API v3 (`composer-api-v1`): present with `chat:write` or `chat:read`. The chat composer on screen now:
   * write methods need `chat:write`, `getText` needs `chat:read`. Nothing is ever sent. Write
   * methods resolve `false` (and `getText` `null`) when no chat is open.
   */
  composer?: {
    sessionId: () => Promise<string | null>;
    getText: () => Promise<string | null>;
    insert: (text: string) => Promise<boolean>;
    setText: (text: string) => Promise<boolean>;
    focus: () => Promise<boolean>;
  };
  /** API v3 (`config-schema-v1`): present when the manifest declares `configSchema`. Secret settings are not readable here. */
  config?: {
    get: <T extends Record<string, unknown> = Record<string, unknown>>() => Promise<PluginPublicConfig<T>>;
    /** A value sets a setting, `null` resets it to its default. */
    set: <T extends Record<string, unknown> = Record<string, unknown>>(values: Partial<Record<keyof T, unknown>>) => Promise<PluginPublicConfig<T>>;
    onChange: (cb: (change: PluginConfigChange) => void) => () => void;
  };
  /** API v3 (`services-v1`): objects shared between plugins in the page. */
  services?: {
    /** Offers a service named in `provides`; withdrawn when the plugin stops or on the returned dispose. */
    provide: (name: string, implementation: Record<string, unknown>) => () => void;
    /** The service, or null when no running plugin offers it. */
    get: <T = Record<string, unknown>>(name: string) => T | null;
    /** Waits until the service is offered (rejects after `timeoutMs`, default 10 s). */
    whenAvailable: <T = Record<string, unknown>>(name: string, options?: { timeoutMs?: number }) => Promise<T>;
    /** Called with the service now (when offered) and each time it is offered again. */
    onAvailable: <T = Record<string, unknown>>(name: string, cb: (service: T, provider: string) => void) => () => void;
    onUnavailable: (name: string, cb: () => void) => () => void;
  };
};

/** Lets a composer contribution change the message being written; nothing is sent. */
export type PluginComposerApi = {
  insertText: (text: string) => void;
  addAttachment: (file: File) => void;
};

/** Data each view slot passes to `mount`/`update`/`run`. */
export type PluginViewProps = {
  'inspector.section': { project: PluginHostContext['project']; session: PluginHostContext['session'] };
  'sidebar.section': { project: PluginHostContext['project'] };
  'sidebar.session.action': { sessionId: string; title: string; projectPath: string | null };
  'header.action': { project: PluginHostContext['project']; session: PluginHostContext['session'] };
  'composer.action': { sessionId: string | null; composer: PluginComposerApi };
  'composer.dock': { sessionId: string | null; isRunning: boolean; composer: PluginComposerApi };
  /** `text` is present only when the plugin holds `chat:read`. */
  'message.action': { messageId: string; role: 'user' | 'assistant'; text?: string };
  /** `input` and `result` are present only when the plugin holds `chat:read`. */
  'tool.view': {
    toolName: string;
    mode: 'input' | 'result';
    status: string | null;
    input?: unknown;
    result?: { content: unknown; isError: boolean } | null;
  };
  'markdown.fence': { language: string; code: string; isStreaming: boolean };
  'settings.section': Record<string, never>;
};

/**
 * What the entry module exports under `views[id]`. Panel slots use mount/update/unmount;
 * action slots (`*.action`) use `run`. One object serves every mount of the view (a fence
 * view may be mounted once per code block), so keep per-mount state keyed by container.
 * Until `mount` resolves, `tool.view` and `markdown.fence` show the built-in rendering,
 * which also stays if mounting fails.
 */
export type PluginViewImplementation<P = any> = {
  mount?: (container: HTMLElement, props: P, host: PluginHostApi) => void | Promise<void>;
  /**
   * Called when the props change; without it the host unmounts and mounts again. One view
   * object serves every place it is mounted, so `container` says which mount changed.
   */
  update?: (props: P, container: HTMLElement) => void;
  unmount?: (container: HTMLElement) => void | Promise<void>;
  /** Action slots (menu items and buttons) call this when the user picks the item. */
  run?: (props: P, host: PluginHostApi) => void | Promise<void>;
};

/** A notification from a plugin: `body` up to 300 characters, `title` up to 80; the same `tag` replaces the previous one. */
export type PluginNotification = { body: string; title?: string; sessionId?: string; tag?: string };

/** Typed helper for one view: `const view: PluginView<'markdown.fence'> = { mount(el, props) {...} }`. */
export type PluginView<S extends PluginViewSlotName> = PluginViewImplementation<PluginViewProps[S]>;

/**
 * API v3: libraries the host shares at `window.__CLAUDEWEB_SHARED__`, so plugin bundles can
 * mark react, react-dom and react/jsx-runtime as external instead of shipping a second copy.
 * `ui` holds a few host components (Button, Badge, Card, Dialog, Input, Tooltip, ...); with
 * `shared-ui-v2` also Switch, Select, Slider, Tabs, EmptyState, Icon and ICON_NAMES.
 */
export type ClaudeWebSharedRuntime = {
  readonly version: 1;
  readonly reactVersion: string;
  readonly react: any;
  readonly 'react-dom': any;
  readonly 'react-dom/client': any;
  readonly 'react/jsx-runtime': any;
  readonly ui: Readonly<Record<string, any>>;
};

export type ClaudeWebPluginModule = {
  /** API v3: implementations of the views declared in `contributes.views`, by view id. */
  views?: Record<string, PluginViewImplementation>;
  /** Called once per live plugin instance before its first slot mounts. */
  activate?: (host: PluginHostApi) => void | Promise<void>;
  /** Called once when the final slot unmounts or the plugin is disabled/updated/uninstalled/logged out. */
  deactivate?: () => void;
  /** Called for `background` and `overlay` slots. */
  mountLayer?: (slot: 'background' | 'overlay', container: HTMLElement, host: PluginHostApi) => void | Promise<void>;
  unmountLayer?: (slot: 'background' | 'overlay', container: HTMLElement) => void;
  /** Called when the user clicks "Open Panel" in Settings -> Plugins (for `settings` slot). */
  mountSettings?: (container: HTMLElement, host: PluginHostApi) => void | Promise<void>;
  unmountSettings?: (container: HTMLElement) => void;
  /** Called for `tab` slots and v1 plugin compatibility. */
  mount?: (container: HTMLElement, host: PluginHostApi) => void | Promise<void>;
  unmount?: (container: HTMLElement) => void;
};
