import type { TFunction } from 'i18next';
import type { CSSProperties } from 'react';
import type { NavigateFunction } from 'react-router-dom';

import type { ResearchPlanStep } from 'shared/research.js';

//----------------- LLM PROVIDER MODEL CATALOG ------------

/** Identifies which coding-agent CLI backs a session, project selection or model list. ClaudeWeb is Claude-only. */
export type LLMProvider = 'claude';

/**
 * Why the signed-in account cannot use a model: its subscription does not
 * include it (Pro), or its seat does not (a Team or Enterprise standard seat).
 */
export type ProviderModelUnavailableReason = 'subscription' | 'seat';

/** One selectable model in a provider's model menu, including its optional reasoning-effort choices. */
export type ProviderModelOption = {
  value: string;
  label: string;
  /** Whether the provider supports the SDK fast-mode setting for this model. */
  supportsFastMode?: boolean;
  /** Set when the account's plan cannot use this model: shown greyed out and not selectable. */
  unavailable?: ProviderModelUnavailableReason;
  description?: string;
  recordId?: number;
  isCustom?: boolean;
  effort?: {
    default?: string;
    values: {
      value: string;
      description?: string;
    }[];
  };
};

/**
 * The full model catalog for one provider: every option plus the value used when the user has not chosen one.
 * `EFFORT_LEVELS` lists, weakest first, the reasoning-effort levels a custom model may declare in the model
 * library; the server derives it from the provider, not from the options, and it is empty without effort support.
 * `CUSTOM_MODELS_ONLY` is the user's "use only my models" flag: while it is on and a custom model exists, the
 * server lists only custom models and the first is `DEFAULT`. Older servers omit it, which means off.
 */
export type ProviderModelsDefinition = {
  OPTIONS: ProviderModelOption[];
  DEFAULT: string;
  EFFORT_LEVELS?: string[];
  CUSTOM_MODELS_ONLY?: boolean;
};

/**
 * User-supplied fields for creating or editing a custom provider model entry.
 * `effort` lists the reasoning-effort levels the model accepts; omit it to keep
 * the stored levels on edit, send `null` to clear them.
 */
export type CustomProviderModelInput = {
  model: string;
  id: string;
  effort?: {
    values: string[];
    default?: string;
  } | null;
};

/** Mutation callbacks a model menu calls to persist custom provider models. */
export type ProviderModelActions = {
  create(provider: LLMProvider, input: CustomProviderModelInput): Promise<void>;
  update(
    provider: LLMProvider,
    existing: ProviderModelOption,
    input: CustomProviderModelInput,
  ): Promise<void>;
  remove(provider: LLMProvider, existing: ProviderModelOption): Promise<void>;
  /** Turns the provider's "use only my models" flag on or off. */
  setCustomModelsOnly(provider: LLMProvider, enabled: boolean): Promise<void>;
};

// ---------------------------

//----------------- PROJECTS AND SESSIONS ------------

/** Identifies the workspace pane the user is looking at; plugin panes are namespaced by plugin id. */
export type AppTab = 'chat' | 'files' | 'shell' | 'git' | 'tasks' | `plugin:${string}`;

/** A message queued to be sent to a session at a future time. */
export type ScheduledMessage = {
  id: string;
  sessionId: string;
  content: string;
  options: Record<string, unknown>;
  /** ISO instant, so the schedule does not move when the user changes time zone. */
  scheduledFor: string;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  /** Why it did not go, when `status` is `failed`. */
  failureReason: string | null;
  createdAt: string;
};

/** A single conversation inside a project, as returned by the sessions API and rendered in the sidebar and chat. */
export type ProjectSession = {
  id: string;
  title?: string;
  summary?: string;
  name?: string;
  createdAt?: string;
  created_at?: string;
  updated_at?: string;
  lastActivity?: string;
  messageCount?: number;
  provider?: LLMProvider;
  __provider?: LLMProvider;
  // Tags the session with the owning project's DB `projectId` so UI handlers
  // (session switching, sidebar focus, etc.) can match against selectedProject.
  __projectId?: string;
  [key: string]: unknown;
};

/** Pagination metadata returned alongside a project's session page. */
type ProjectSessionMeta = {
  total?: number;
  hasMore?: boolean;
  [key: string]: unknown;
};

/** Task Master provisioning state for a project, used to decide whether the tasks tab is available. */
type ProjectTaskmasterInfo = {
  hasTaskmaster?: boolean;
  status?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

// After the projectName → projectId migration the backend no longer returns a
// folder-derived `name` string. Projects are now addressed everywhere by the
// DB-assigned `projectId` (primary key in the `projects` table), and the UI
// uses the same identifier for routing, state keys and API calls.
/** A workspace project as the UI knows it: identity, path, star state and its loaded sessions. */
export type Project = {
  projectId: string;
  displayName: string;
  fullPath: string;
  path?: string;
  isStarred?: boolean;
  sessions?: ProjectSession[];
  sessionMeta?: ProjectSessionMeta;
  taskmaster?: ProjectTaskmasterInfo;
  [key: string]: unknown;
};

/** Progress payload streamed while the backend enumerates projects, used to drive the sidebar loading bar. */
export type LoadingProgress = {
  kind?: 'loading_progress';
  phase?: string;
  current: number;
  total: number;
  currentProject?: string;
  [key: string]: unknown;
};

// ---------------------------


//----------------- SESSION PROCESSING STATE ------------

/**
 * One job a live session has scheduled for itself — a CronCreate cron, a
 * ScheduleWakeup wake-up or a /loop tick — as the Claude runtime tracks it.
 * Such a job runs inside the session's CLI process, so it is listed only
 * while that process is up to fire it.
 *
 * `schedule` is a 5-field cron expression in the server's local time;
 * `humanSchedule` is the CLI's own wording of it, when it gave one.
 * `nextFireAt` and `expiresAt` are epoch ms; a recurring job is deleted by
 * the CLI 30 days after it was made.
 */
export type SessionCronSummary = {
  id: string;
  schedule: string;
  humanSchedule?: string;
  recurring: boolean;
  /** What is sent to the session when the job fires. */
  prompt: string;
  /** ScheduleWakeup's stated reason for waking. */
  reason?: string;
  kind: 'cron' | 'wakeup';
  createdAt: number;
  nextFireAt?: number;
  expiresAt?: number;
  /**
   * The session's CLI process has ended, so nothing fires the job for now.
   * The CLI restores it from the transcript when the session is next resumed,
   * which the next message does.
   */
  dormant?: boolean;
};

/**
 * One background task — a spawned agent, a workflow run or a backgrounded
 * command — that a session still has running after its turn ended. Listed by
 * the running-sessions poll and derived from the transcript between polls;
 * `taskId` is what `chat.stop-task` addresses.
 */
export type BackgroundTaskSummary = {
  taskId: string;
  toolUseId: string;
  /** The SDK's kind: `local_agent`, `local_workflow` or `local_bash`. */
  taskType: string;
  description: string;
  workflowName?: string;
  /** When the task started (epoch ms). The activity indicator counts from the earliest. */
  startedAt: number;
  /**
   * The task was launched by a subagent or workflow agent, not by the
   * session's own turn: its `toolUseId` names a call in that agent's
   * transcript, so no card in this session's transcript matches it. Listed so
   * it can still be stopped; not counted as the session's own work.
   */
  nested?: boolean;
};

/** What a busy session is doing, as shown by the activity indicator: producing a response, or only running background tasks. */
export type SessionActivity = {
  /** Provider-supplied status line; null renders the default activity label. */
  statusText: string | null;
  canInterrupt: boolean;
  /**
   * When this request was first marked as processing (client clock). Drives
   * the elapsed-time display and the stale `chat_subscribed` idle-ack guard.
   * For background-only work it is the earliest task's start.
   */
  startedAt: number;
  /**
   * Set when no response is being produced and only background tasks keep
   * the session busy. The composer stays usable: the CLI accepts a new turn
   * while they run.
   */
  background?: boolean;
  /** The background tasks the session still has running, with or without a response in flight. */
  tasks?: BackgroundTaskSummary[];
};

/** Every busy session, keyed by session id. Read it to tell whether a session is busy; check `background` to tell how. */
export type SessionActivityMap = ReadonlyMap<string, SessionActivity>;

/** Marks a session as producing a response; call it as soon as a send is dispatched so the UI reacts immediately. */
export type MarkSessionProcessing = (
  sessionId?: string | null,
  activity?: { statusText?: string | null; canInterrupt?: boolean },
) => void;

/** Marks a session's response as finished; `ifStartedBefore` lets a late acknowledgement clear only a stale run. Leaves background-only work alone, which it says nothing about. */
export type MarkSessionIdle = (
  sessionId?: string | null,
  opts?: { ifStartedBefore?: number },
) => void;

/** Records the background tasks a session still has once its turn ended; an empty list marks it idle. */
export type MarkSessionBackground = (
  sessionId: string,
  tasks: BackgroundTaskSummary[],
) => void;

/** Reads one session's current activity without subscribing to the map, for logic that runs on a websocket frame. */
export type GetSessionActivity = (sessionId: string) => SessionActivity | undefined;

/** Replaces the whole processing map with the server's view, used by the periodic running-sessions poll. */
export type SyncProcessingSessions = (
  sessions: readonly SessionActivitySnapshot[],
) => void;

/** Reports whether one session is currently producing a response; false for one that only has background tasks running. */
export type IsSessionProcessing = (sessionId?: string | null) => boolean;

/** One running session as reported by the server, before it is folded into the client-side activity map. */
export type SessionActivitySnapshot = {
  sessionId: string;
  statusText?: string | null;
  canInterrupt?: boolean;
  startedAt?: number;
  /** True when the server lists the session for its background tasks alone, with no chat run. */
  background?: boolean;
  tasks?: BackgroundTaskSummary[];
};

// ---------------------------

//----------------- REALTIME TRANSPORT ------------

/**
 * One frame received from the chat websocket. The server guarantees every
 * frame carries a `kind` (provider message kinds plus gateway kinds such as
 * `chat_subscribed`, `session_upserted`, `loading_progress`,
 * `protocol_error`). The synthetic `websocket_reconnected` kind is injected
 * client-side when the socket re-opens after a drop.
 */
export type ServerEvent = {
  kind?: string;
  type?: string;
  sessionId?: string;
  seq?: number;
  [key: string]: unknown;
};


// ---------------------------

//----------------- SHARED UI PRIMITIVES ------------

/** Progress state of a single queue row, driving the indicator the Queue primitive renders. */
export type QueueItemStatus = 'completed' | 'in_progress' | 'pending';

// ---------------------------

//----------------- AUTH ------------


// ---------------------------

//----------------- CHAT MESSAGES AND PERMISSIONS ------------

/** Permission preset a provider runs a turn under ('default', 'acceptEdits', 'auto', 'bypassPermissions' or 'plan'), chosen in the composer and sent with each message; the backend capability matrix decides which values a given provider accepts. */
export type PermissionMode = 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'plan';

/** A non-image file attached to a chat message, described by its path in the server-managed attachment store plus display metadata so it can be listed and downloaded. */
export type ChatAttachment = {
  /** Absolute path inside the server-managed chat attachment store. */
  path?: string;
  name?: string;
  mimeType?: string;
  size?: number;
};

/** A chat attachment that is an image, extending ChatAttachment with the inline base64 data URL that Claude history uses when no stored path is available. */
export type ChatImage = {
  /** Inline data URL (Claude history stores image attachments as base64). */
  data?: string;
} & ChatAttachment;

/** One stored memory an assistant reply drew on, naming the file and line range read plus what was taken from it, shown as a footnote under the reply so a memory-derived claim stays traceable. */
export type MemoryCitation = {
  /** File and line range that was read, e.g. `MEMORY.md:137-142`. */
  source: string;
  /** What the reply took from that range, when the provider states it. */
  note?: string;
};

/** One entry in a subagent's recorded timeline, normalized by the backend from either provider's transcript; `kind` decides whether the tool fields or `content` carry the entry, so read only the set that matches. */
export type SubagentActivity = {
  kind: 'tool' | 'text' | 'thinking';
  timestamp?: string;
  toolId?: string;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: ToolResult | null;
  content?: string;
};

/** Identity and lifecycle of one spawned subagent as the backend reports it; present on the tool call that spawned the agent and used to draw its container header. */
/**
 * A compaction, as the transcript records it.
 *
 * `running` is the status the CLI sends when it starts compacting, `done` the
 * boundary it sends when it has, `failed` a compaction that did not finish.
 * The token counts and duration only come with a boundary.
 */
export type CompactionInfo = {
  phase: 'running' | 'done' | 'failed';
  trigger?: 'manual' | 'auto';
  preTokens?: number;
  postTokens?: number;
  durationMs?: number;
  error?: string | null;
};

/** Where a background task — a spawned agent, a workflow run or a backgrounded command — stands: `stopped` is one whose session process ended before it reported, so no outcome exists and none is coming. */
export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'stopped';

export type SubagentInfo = {
  id: string;
  name?: string;
  type?: string;
  description?: string;
  /** `stopped` is a background agent whose session process ended before it reported: no outcome exists and none is coming. */
  status: BackgroundTaskStatus;
  model?: string;
  /** Total entries the agent recorded, which exceeds the received timeline when a long run was truncated for transport. */
  activityCount?: number;
};

/** One rendered entry in a chat transcript — user turn, assistant turn, tool call and result, local command output, or subagent container — and the shape the chat message list and message components consume. */
export type ChatMessage = {
  type: string;
  content?: string;
  displayText?: string;
  timestamp: string | number | Date;
  images?: ChatImage[];
  files?: ChatAttachment[];
  reasoning?: string;
  /**
   * The provider's identifier for the transcript row behind this message, when
   * the provider has stable per-row identity. Present on user turns from
   * Claude; it is the anchor "edit this message" and "fork from here" send back.
   */
  transcriptAnchorId?: string;
  /**
   * Set on the optimistic echo of a message being sent as a replacement for an
   * already-sent one, naming the anchor it replaces. Local to this client.
   */
  replacesAnchorId?: string;
  /**
   * The model that produced this assistant turn, as the provider reported it
   * on the transcript row. Absent on user turns and on rows the provider
   * fabricated locally, so the footer shows nothing rather than guessing.
   */
  model?: string;
  isThinking?: boolean;
  isStreaming?: boolean;
  isToolUse?: boolean;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: ToolResult | null;
  toolId?: string;
  toolCallId?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  /** Set on the row that stands in for a compaction, so it is drawn as one. */
  compact?: CompactionInfo;
  /** The summary that compaction produced, folded into the row above rather than left loose. */
  compactSummary?: string;
  isSubagentContainer?: boolean;
  /** The agent this row spawned, when it spawned one. Its presence is what makes a row a subagent container. */
  subagent?: SubagentInfo;
  /** What that agent did, in order. Empty while the agent is still starting up. */
  subagentActivity?: SubagentActivity[];
  /** The workflow run this row launched, as the backend read it on the last history load. */
  workflow?: WorkflowInfo;
  /** The latest live word on the background task this row launched, while the run is in flight. */
  taskStatus?: LiveTaskStatus;
  /** Set on the row that stands for a background task's completion report, with the status it reported. */
  isTaskNotification?: boolean;
  taskNotificationStatus?: string;
  /** Stored memory this reply drew on, shown as a footnote beneath it. */
  memoryCitations?: MemoryCitation[];
  /** Lifecycle the provider reported for this tool call, when it reports one; otherwise the status is inferred from whether a result has arrived. */
  toolStatus?: string;
  [key: string]: unknown;
};

/** The user's locally persisted Claude preferences (allowed and disallowed tool lists, permission skipping and project sort order) read from and written back to browser storage. */
export type ClaudeSettings = {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
  projectSortOrder: string;
  lastUpdated?: string;
  [key: string]: unknown;
};

/** A proposed Claude tool-permission rule derived from a denied tool call, offered to the user so that tool can be added to the stored allow list in one click. */
export type ClaudePermissionSuggestion = {
  toolName: string;
  entry: string;
  isAllowed: boolean;
};

/** Outcome of writing a tool-permission rule into the stored Claude settings, reporting whether it succeeded, whether the rule was already allowed, and the resulting settings. */
export type PermissionGrantResult = {
  success: boolean;
  alreadyAllowed?: boolean;
  updatedSettings?: ClaudeSettings;
};

/** A tool-permission request awaiting the user's decision, identified by its requestId and carrying the tool name, input and context needed to render the prompt and reply to the backend. */
export type PendingPermissionRequest = {
  requestId: string;
  toolName: string;
  input?: unknown;
  context?: unknown;
  sessionId?: string | null;
  receivedAt?: Date;
};

/** One question asked by the AskUserQuestion tool, with its answer options, whether more than one option may be selected, and whether a typed answer is offered (`custom: false` hides it; OpenCode's questions can set it). */
export type Question = {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
  custom?: boolean;
};

/** Options for a programmatic session navigation, currently only whether the route change should replace the current history entry instead of pushing a new one. */
export type SessionNavigationOptions = {
  replace?: boolean;
};

/** Context handed to the workspace when a chat run creates a session, naming the provider that created it, the owning project and the session summary, so the session can be selected and labelled. */
export type SessionEstablishedContext = {
  provider: LLMProvider;
  project: Project;
  summary?: string | null;
};

/** The result returned for a tool call, carrying its content, error flag, timestamp and any provider-specific extras that the tool renderers read. */
export type ToolResult = {
  content?: unknown;
  isError?: boolean;
  timestamp?: string | number | Date;
  toolUseResult?: unknown;
  [key: string]: unknown;
};

/** One selectable answer for a Question, with the label shown to the user and an optional explanatory description. */
type QuestionOption = {
  label: string;
  description?: string;
};

// ---------------------------

/** Live connector state, shared by the provider API and workspace inspector. */
//----------------- CMCP PAIRING AND CONNECTOR STATUS ------------
/** Public claim included with a browser login opened by CMCP. */
export type CmcpPairing = {
  id: string;
  claim: string;
  platform: 'windows' | 'mac' | 'linux';
  route: 'web' | 'ssh';
};

/** Sign-in action selected when the server has active devices. */
export type DeviceLoginChoice = { mode: 'join' | 'takeover' | 'another-main'; replace?: string };

/** The kind of computer a CMCP connector reaches. */
export type McpConnectorPlatform = 'windows' | 'linux' | 'mac';
/** How CMCP reaches that computer: through the ClaudeWeb URL login or over SSH. */
export type McpConnectorRoute = 'web' | 'ssh';
export type McpConnectionStatus = {
  /** Stable pairing ID and saved display information, present for paired devices. */
  deviceId?: string;
  label?: string;
  nickname?: string;
  mcpAllowed?: boolean;
  name: string;
  status: 'connected' | 'disconnected' | 'connecting' | 'idle';
  /** CMCP only, when known. */
  platform?: McpConnectorPlatform;
  /** CMCP only: the routes connected now, or the one it would use while none is. */
  routes?: McpConnectorRoute[];
};

//----------------- FILE PANEL NAVIGATION ------------

/** The file panel's independently browsed location; filesystem operations follow the service account's OS permissions. */
export type FileTreeBrowseResult = {
  path: string;
  parentPath: string | null;
  projectPath: string;
  readOnly: boolean;
  files: FileTreeNode[];
};

//----------------- CHAT SESSION STORE ------------

/** A provider-agnostic transcript event as normalized by the backend adapters, with all kind-specific fields kept flat; it is the shape the session store holds and that chat converts into ChatMessage for rendering, so treat it as the wire contract rather than a view model. */
export type NormalizedMessage = {
  id: string;
  /**
   * The provider's own id for the transcript row behind this message, when the
   * provider has stable per-row identity (today: Claude). Sent back as the
   * anchor for "edit this message" and "fork from here".
   */
  transcriptAnchorId?: string;
  /**
   * Set only on the client-side optimistic echo of an edited message, naming
   * the anchor that echo replaces. Never sent by the backend.
   *
   * The truncation that follows an edit clears every live row, because they
   * belonged to the turn being replaced. This tag is what tells the store the
   * replacement itself is not one of them.
   */
  replacesAnchorId?: string;
  /**
   * How many persisted rows survived the cut this echo was sent for, stamped
   * when the truncation is applied.
   *
   * The echo is retired once the provider persists it, and that is decided by
   * matching text and attachments inside a time window. That is enough until a
   * rewind re-stamps the surviving turns — a provider that has to branch
   * writes the copy with the timestamps of the copy — because an earlier turn
   * with the same words then sits inside the window and retires the message
   * the user just sent. The replacement can only be a row that was not there
   * when the cut was made, so this is where those rows begin.
   */
  replacesAfterRowCount?: number;
  /** Persisted rows already present when this local user echo was sent; they cannot acknowledge a new turn. */
  serverIdsBeforeSend?: string[];
  sessionId: string;
  timestamp: string;
  provider: LLMProvider;
  kind: MessageKind;
  /**
   * Per-run monotonic sequence number assigned by the backend to live
   * websocket events. Used to compute `lastSeq` for `chat.subscribe` replay;
   * REST history messages do not carry it.
   */
  seq?: number;

  // kind-specific fields (flat for simplicity)
  role?: 'user' | 'assistant';
  content?: string;
  /**
   * `stream_delta`: which block the streamed text belongs to — the reply
   * (`text`, the default) or the thinking summary before it.
   */
  blockType?: 'text' | 'thinking';
  /** A client-side `thinking` row still being streamed; the complete row replaces it. */
  streaming?: boolean;
  /** `session_crons`: the jobs the session has scheduled for itself. */
  crons?: SessionCronSummary[];
  /**
   * The model that answered this turn, as the backend read it off the
   * provider's own record of the row (today: Claude's `message.model`). Never
   * set on a user turn — no provider records which model a request went out
   * with — and never a placeholder the provider synthesized.
   */
  model?: string;
  /**
   * Mirrors optional transcript metadata from the server.
   *
   * These fields are currently used by Claude history normalization so local
   * slash commands, local stdout, and compact summaries do not disappear when
   * the session store hydrates from REST history.
   */
  displayText?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  /** Set by the provider on the row that stands in for a compaction. */
  compact?: CompactionInfo;
  images?: Array<{ path?: string; data?: string; name?: string }>;
  files?: Array<{ path?: string; name?: string; mimeType?: string; size?: number }>;
  toolName?: string;
  toolInput?: unknown;
  toolId?: string;
  toolResult?: { content: string; isError: boolean; toolUseResult?: unknown } | null;
  /** A `tool_result` row's structured output — a launch acknowledgement's task id and metadata, a search's file list. */
  toolUseResult?: unknown;
  isError?: boolean;
  text?: string;
  tokens?: number;
  canInterrupt?: boolean;
  tokenBudget?: unknown;
  requestId?: string;
  input?: unknown;
  context?: unknown;
  newSessionId?: string;
  status?: string;
  summary?: string;
  exitCode?: number;
  actualSessionId?: string;
  parentToolUseId?: string;
  /** Timeline of a spawned subagent's work, attached by the backend to the tool call that spawned it. */
  subagentTools?: SubagentActivity[];
  /** Identity and lifecycle of that subagent. */
  subagent?: SubagentInfo;
  /** The workflow run a `Workflow` call launched, attached by the backend from the run's journal. */
  workflow?: WorkflowInfo;
  /** Stored memory this reply drew on, when the provider reports it. */
  memoryCitations?: MemoryCitation[];
  isFinal?: boolean;
  // Cursor-specific ordering
  sequence?: number;
  rowid?: number;
  /**
   * `task_status` fields: one live lifecycle event of a background task.
   * `toolUseId` names the call that launched it and is absent on `updated`,
   * which is keyed by `taskId` alone; `status` and `summary` above carry the
   * event's own.
   */
  event?: 'started' | 'progress' | 'updated' | 'notification';
  taskId?: string;
  toolUseId?: string;
  taskType?: string;
  workflowName?: string;
  description?: string;
  usage?: TaskUsage;
  outputFile?: string;
  /** A workflow's `progress` only: where each agent the run spawned stands. */
  agents?: WorkflowAgentProgress[];
};

/** What a background task has spent so far — tokens, tool calls and wall time — as the CLI reports it while the task runs and when it ends. */
export type TaskUsage = {
  totalTokens: number;
  toolUses: number;
  durationMs: number;
};

/** One agent a workflow run spawned, as its journal records it: the label and phase the script gave it (older scripts gave neither) and whether it has finished. */
export type WorkflowAgentInfo = {
  id: string;
  label?: string;
  phase?: string;
  /** `stopped` is an agent the journal never settled although the run itself has — abandoned by a stop or a resume that re-ran the step. */
  status: 'running' | 'completed' | 'failed' | 'stopped';
};

/** A `Workflow` call's run as the backend read it from disk; `stopped` is a run whose session process ended before it reported, and an empty agent list is a run that left no journal behind. */
export type WorkflowInfo = {
  runId: string;
  name: string;
  description?: string;
  status: BackgroundTaskStatus;
  agents: WorkflowAgentInfo[];
  agentCounts: { total: number; completed: number; failed: number; running: number; stopped: number };
  scriptPath?: string;
};

/**
 * The latest live word on a background task, folded from the session's
 * `task_status` events onto the tool call that launched it. It is what a card
 * reads while the run is in flight; on a history reload the backend's
 * `subagent` or `workflow` carries the settled outcome instead.
 */
export type LiveTaskStatus = {
  status: BackgroundTaskStatus;
  /** The id the events name the task by, which is what stopping it addresses. */
  taskId?: string;
  taskType?: string;
  workflowName?: string;
  description?: string;
  summary?: string;
  usage?: TaskUsage;
  /** A workflow's only: where each agent the run spawned stands, from its latest progress event. */
  agents?: WorkflowAgentProgress[];
};

/**
 * Where one agent of a running workflow stands, as the SDK reports it on the
 * run's progress events. An entry with no `agentId` is a slot the script has
 * queued but not yet started, identified by `index` alone; `lastToolName` and
 * `lastToolSummary` are the agent's own latest tool call.
 */
export type WorkflowAgentProgress = {
  index: number;
  label?: string;
  /** The title of the script phase the agent runs under, when it has one. */
  phase?: string;
  agentId?: string;
  model?: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  startedAt?: number;
  lastToolName?: string;
  lastToolSummary?: string;
  promptPreview?: string;
  tokens?: number;
  toolCalls?: number;
  durationMs?: number;
  resultPreview?: string;
};

/** Discriminator on NormalizedMessage naming which kind of transcript event it carries — plain text, tool use or result, thinking, stream delta or end, error, completion, status, permission request/resolution/cancellation, session creation, interactive prompt, or task notification. */
type MessageKind =
  | 'text'
  | 'tool_use'
  | 'tool_result'
  | 'thinking'
  | 'stream_delta'
  | 'stream_end'
  | 'error'
  | 'complete'
  /** The session runs again after its `complete`: a held process started a turn of its own. */
  | 'turn_resumed'
  | 'status'
  | 'permission_request'
  | 'permission_resolved'
  | 'permission_cancelled'
  | 'session_created'
  | 'history_truncated'
  | 'task_notification'
  | 'task_status'
  | 'session_crons';

// ---------------------------

//----------------- CHAT COMPOSER ------------

/** Result payload of the chat `/model` slash command, describing the session's current provider and model plus the model catalog it may switch to, used to populate the command modal's model picker. */
export type ModelCommandData = {
  current?: {
    provider?: string;
    providerLabel?: string;
    model?: string;
  };
  available?: Partial<Record<LLMProvider, string[]>>;
  availableModels?: string[];
  availableOptions?: ProviderModelOption[];
  defaultModel?: string;
};

/** Result payload of the chat `/cost` slash command, carrying the session's token usage totals and input/output breakdown for the command modal's usage view. */
export type CostCommandData = {
  tokenUsage?: {
    used?: number;
    total?: number;
  };
  tokenBreakdown?: {
    input?: number;
    output?: number;
  };
  provider?: string;
  model?: string;
};

/** Result payload of the chat `/status` slash command, carrying server version, uptime, provider/model and process telemetry for the command modal's status view. */
export type StatusCommandData = {
  version?: string;
  packageName?: string;
  uptime?: string;
  model?: string;
  provider?: string;
  nodeVersion?: string;
  platform?: string;
  pid?: number;
  memoryUsage?: {
    rssMb?: number;
    heapUsedMb?: number;
    heapTotalMb?: number;
  };
};

/** Result payload of the chat `/help` slash command, carrying either pre-rendered help content or the list of available commands for the command modal's help view. */
export type HelpCommandData = {
  content?: string;
  format?: string;
  commands?: Array<{
    name: string;
    description?: string;
    namespace?: string;
  }>;
};

/** Wrapper pairing a CommandModalKind with its matching command result data; pass it as the single payload prop that tells the chat command modal which slash-command result to render, or null to close it. */
export type CommandModalPayload = {
  kind: CommandModalKind;
  data: HelpCommandData | ModelCommandData | CostCommandData | StatusCommandData;
};

/** A composer message queued while its session is still busy, holding the text, the in-memory and already-uploaded attachments and the send options snapshotted at queue time so it can be auto-sent unchanged once the session goes idle. */
export type QueuedDraft = {
  content: string;
  /** Browser files retained while this composer stays mounted, for editing. */
  attachments: File[];
  /** JSON-safe descriptors uploaded when the message is queued. */
  uploadedAttachments?: unknown[];
  /**
   * Send options snapshotted at queue time. Persisted with the draft so the
   * app-level auto-send can dispatch the message with the right model and
   * permission settings while another session is being viewed.
   */
  options?: QueuedSendOptions;
};

/** Viewport-relative placement box (right/bottom offsets plus max height and width) computed for a composer popover so the model and permission menus stay inside the window. */
export type ComposerMenuAnchor = {
  right: number;
  bottom: number;
  maxHeight: number;
  maxWidth: number;
};

/** The TaskMaster actions listed in the composer's add menu; built by the task-master module's useComposerTaskMenu and rendered by chat's ComposerAddMenu. */
export type ComposerTaskMenu = {
  /** False until the open project is initialised for TaskMaster; the menu then offers only initialisation. */
  isReady: boolean;
  /** The first pending or in-progress task, or null when nothing is left to do. */
  nextTask: { id: string; title: string } | null;
  /** PRD file names in the project's .taskmaster/docs, or null until onLoadPrdFiles has finished. */
  prdFiles: string[] | null;
  onInitialize: () => void;
  /** Opens the task board, or null where no board can be shown. */
  onShowBoard: (() => void) | null;
  onStartNextTask: () => void;
  onLoadPrdFiles: () => void;
  onGenerateFromPrd: (fileName: string) => void;
};

/** One selectable slash command — built-in, user-defined or skill-backed — as listed in the chat composer's command menu and executed when the user picks it. */
export type SlashCommand = {
  name: string;
  description?: string;
  namespace?: string;
  path?: string;
  type?: 'built-in' | 'custom' | 'skill' | string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

/** Discriminator naming which slash-command result the chat command modal is showing: 'help', 'models', 'cost' or 'status'. */
type CommandModalKind = 'help' | 'models' | 'cost' | 'status';

// ---------------------------

//----------------- CHAT STORAGE ------------

/**
 * Composer options captured when a message is queued, so the message can be
 * sent later with the exact settings (model, permission mode, tools) the
 * session's composer had at queue time — even from outside the composer,
 * e.g. the app-level auto-send that fires while another session is viewed.
 */
export type QueuedSendOptions = Record<string, unknown>;

// ---------------------------

//----------------- CHAT MESSAGE RENDERING ------------

/** Function that turns an old/new string pair into rendered diff lines; the chat session state supplies one memoized, caching instance so each file diff is computed only once. */
export type DiffCalculator = (oldStr: string, newStr: string) => DiffLine[];

/** A synthetic transcript entry standing for a run of consecutive tool calls (with any visible reasoning between them), produced by the message grouping pass and identified by its `_isGroup` flag so the message list can collapse the run into one expandable line. */
export type ToolGroupItem = {
  _isGroup: true;
  /** The first call's tool. */
  toolName: string;
  messages: ChatMessage[];
  timestamp: ChatMessage['timestamp'];
  /**
   * Summary line for the collapsed group, built while grouping so the tool-input
   * JSON parsing it needs never runs during render.
   */
  preview: string;
  /** Tool calls in the run; reasoning rows kept between them are not counted. */
  toolCount: number;
  /** Calls whose result came back as an error. */
  failedCount: number;
  /** The MCP server or built-in tool every call went to, or null when the run mixes them. */
  sourceName: string | null;
  /** Each row's one-line input summary, aligned with `messages`; empty for reasoning rows. */
  callPreviews: string[];
};

/** One line of a rendered file diff, marked 'added' or 'removed', with its text and line number. */
export type DiffLine = {
  type: 'added' | 'removed';
  content: string;
  lineNum: number;
};

/**
 * One stretch of a file edit. `lines` start with ' ' (unchanged), '-' or '+'.
 * `oldStart`/`newStart` are the file's own line numbers when Claude Code
 * recorded them (`structuredPatch`), 0 when only the edited snippet is known.
 * `edit` numbers the edits a turn made to the file, so stretches of
 * different edits are never measured against each other.
 */
export type FileChangeHunk = { oldStart: number; newStart: number; lines: string[]; edit: number };

/** What one turn did to one file, gathered from its Edit / MultiEdit / Write results. */
export type FileChange = { path: string; added: number; removed: number; created: boolean; hunks: FileChangeHunk[] };

/** Every file one conversation turn changed, for the change summary card and the Changes panel. */
export type TurnChanges = { id: string; files: FileChange[]; added: number; removed: number };

/** How many lines one file edit added and removed, for the `+12 -3` badge on a diff's header. */
export type DiffStats = {
  added: number;
  removed: number;
};

// ---------------------------

//----------------- CHAT TOOL RENDERING ------------

/** One entry of an agent todo list as produced by the TodoWrite/TodoRead tools, rendered as a single status row in the tool todo-list view. */
export type TodoItem = {
  id?: string;
  content: string;
  status: string;
  priority?: string;
  activeForm?: string;
};

/** Display state of a tool call — 'running', 'completed', 'error' or 'denied' — used to choose the status badge and styling shown beside it in the transcript. */
export type ToolStatus = 'running' | 'completed' | 'error' | 'denied';

/** Props contract that every interactive permission panel implements, giving the panel the pending request, the name of the agent asking (for its header) and the callback it calls to allow or deny that request; use it when registering a panel in the permission panel registry. */
export type PermissionPanelProps = {
  request: PendingPermissionRequest;
  agentLabel?: string;
  onDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; updatedInput?: unknown },
  ) => void;
};

// ---------------------------

//----------------- CODE EDITOR ------------

/** The before/after strings of a pending edit attached to a file opened in the code editor, used to drive the editor's inline merge/diff view; extra keys are tolerated because it comes straight from tool payloads. */
export type CodeEditorDiffInfo = {
  old_string?: string;
  new_string?: string;
  [key: string]: unknown;
};

/** A file handed to the code editor for viewing or editing, carrying its display name, workspace-relative path, owning DB projectId for read/save requests and any diff to highlight. */
export type CodeEditorFile = {
  /** Deliverable cards prefer a read-only preview; file-tree entries keep the editor. */
  view?: 'preview' | 'editor';
  name: string;
  path: string;
  // DB projectId; used by the editor to build `/api/file-tree/projects/:projectId/file`
  // URLs for reading and saving content.
  projectId?: string;
  diffInfo?: CodeEditorDiffInfo | null;
  // 1-based line to reveal when the file opens (from a `path:line` reference).
  line?: number | null;
  [key: string]: unknown;
};

/** One request to reveal a line in the editor. The code editor builds a new object per opened file so the surface can tell a fresh request apart from a re-render, and jump only once per request. */
export type CodeEditorGotoTarget = {
  // 1-based, clamped to the document by the editor surface.
  line: number;
};

/** The category of browser-renderable media a file maps to, used by the code editor to decide whether to show an inline image, PDF, video or audio preview instead of a text buffer. */
export type PreviewKind = 'image' | 'pdf' | 'video' | 'audio';

// ---------------------------

//----------------- FILE TREE ------------

/** Progress, completion or failure state of one in-flight file-tree upload, produced by the upload hook and rendered by the file tree's progress banner. */
export type FileTreeUploadProgressState = {
  status: 'uploading' | 'complete' | 'error';
  progress: number;
  fileCount: number;
  uploadedCount?: number;
  fileName?: string;
  targetPath?: string;
  error?: string;
};

/** Which density the file tree renders its rows at (simple, compact or detailed), chosen in the file tree header and persisted in local storage. */
export type FileTreeViewMode = 'simple' | 'compact' | 'detailed';

/** One request to reveal a directory in the file tree, coming from a `path/` reference in a chat message. The workspace builds a new object per click so the tree re-reveals a folder the user collapsed again in the meantime. */
export type DirectoryRevealRequest = {
  // As written in the message: relative to the project root, or absolute.
  path: string;
};

/** One file or directory entry in a project's file listing, with directories carrying their loaded `children`; used across the file tree for rendering, searching and filtering. */
export type FileTreeNode = {
  name: string;
  type: FileTreeItemType;
  path: string;
  size?: number;
  modified?: string;
  permissionsRwx?: string;
  children?: FileTreeNode[];
  [key: string]: unknown;
};

/** The image the file tree asked to preview, carrying the path plus the DB `projectId` the image viewer needs to build its raw content URL. */
export type FileTreeImageSelection = {
  name: string;
  path: string;
  projectPath?: string;
  // DB projectId; used by ImageViewer to build the raw content URL.
  projectId: string;
};


/** Whether a file tree entry is a file or a directory; use it instead of repeating the string union wherever `FileTreeNode`-shaped data is handled. */
type FileTreeItemType = 'file' | 'directory';

// ---------------------------

//----------------- GIT PANEL ------------

/** The old/new text of a single edit, handed to the code editor so it can open a file focused on that change. */
type FileDiffInfo = {
  old_string: string;
  new_string: string;
};

/** Callback the git panel calls to open a file in the code editor, optionally focused on one edit. */
export type FileOpenHandler = (filePath: string, diffInfo?: FileDiffInfo) => void;


/** Which tab the git panel is showing (changes, compare, history, branches or worktrees), driving both the tab bar and which data its controller loads. */
export type GitPanelView = 'changes' | 'compare' | 'history' | 'branches' | 'worktrees';

/** Single-letter git status of a changed file (M, A, D, R or U), used to pick its label and badge styling; the Changes tab groups only M/A/D/U, while R (renamed) appears in the Compare tab. */
export type FileStatusCode = 'M' | 'A' | 'D' | 'R' | 'U';

/** The git action a confirmation dialog is guarding, selecting that dialog's title, action label and colour scheme. */
export type ConfirmActionType = 'discard' | 'delete' | 'commit' | 'pull' | 'push' | 'publish' | 'revertLocalCommit' | 'deleteBranch';

/** Payload of the git status endpoint: the current branch plus working-tree paths grouped by status, or the error and `notGitRepository` fields when the project has no usable repository. */
export type GitStatusResponse = {
  branch?: string;
  hasCommits?: boolean;
  modified?: string[];
  added?: string[];
  deleted?: string[];
  untracked?: string[];
  /** Paths with index-side changes — mirrors the real git index. */
  staged?: string[];
  error?: string;
  details?: string;
  /** True when the project directory is not a git repository — the UI offers `git init`. */
  notGitRepository?: boolean;
};

/** Upstream state of the current branch (remote name, ahead/behind counts, up-to-date flag) that the git panel header and branches view use to enable fetch, pull, push and publish. */
export type GitRemoteStatus = {
  hasRemote?: boolean;
  hasUpstream?: boolean;
  branch?: string;
  remoteBranch?: string;
  remoteName?: string | null;
  ahead?: number;
  behind?: number;
  isUpToDate?: boolean;
  message?: string;
  error?: string;
};

/** One commit in the history list, including the parent hashes and ref decorations the commit graph needs to lay out lanes. */
export type GitCommitSummary = {
  hash: string;
  author: string;
  email?: string;
  date: string;
  message: string;
  stats?: string;
  /** Parent commit hashes — drives the History view commit graph. */
  parents?: string[];
  /** Ref decorations, e.g. "HEAD -> main", "origin/main", "tag: v1.0". */
  refs?: string[];
};

/** Unified diff text keyed by file path, used both for working-tree diffs and for the per-file diffs of an expanded commit. */
export type GitDiffMap = Record<string, string>;

/** A pending confirmation dialog — its message, confirm handler and optional escalated alternative — raised by git panel actions and rendered by the shared Confirmation UI. */
export type ConfirmationRequest = {
  type: ConfirmActionType;
  message: string;
  onConfirm: () => Promise<void> | void;
  alternateConfirmation?: {
    label: string;
    description: string;
    actionLabel: string;
    onConfirm: () => Promise<void> | void;
  };
};

/** The `error` and `details` fields any git API response may carry; intersect it with a route's own payload type instead of redeclaring them. */
export type GitApiErrorResponse = {
  error?: string;
  details?: string;
};

/** Response of a git write endpoint such as commit, pull, push or revert: the shared error fields plus `success` and the raw git `output`. */
export type GitOperationResponse = GitApiErrorResponse & {
  success?: boolean;
  output?: string;
};

/** Response of the single-file diff endpoints (`/diff`, `/branch-diff/file`): the shared error fields plus the unified `diff` text with its headers stripped. */
export type GitFileDiffResponse = GitApiErrorResponse & {
  diff?: string;
};

/** One file the working copy changed relative to the compare base's merge base, as listed by the branch-diff endpoint; `oldPath` is only set for renames. */
export type GitBranchDiffFile = {
  path: string;
  oldPath?: string;
  status: FileStatusCode;
};

/** Payload of the branch-diff endpoint: the requested `base`, the merge-base sha it resolved to and the changed `files`, or the shared error fields plus a stable `code` (e.g. `GIT_NO_MERGE_BASE`) when the base cannot be compared. */
export type GitBranchDiffResponse = GitApiErrorResponse & {
  base?: string;
  mergeBase?: string;
  files?: GitBranchDiffFile[];
  code?: string;
};

/** One git worktree as reported by the worktrees API, including its branch, ahead/behind counts and the linked project used to open it. */
export type WorktreeInfo = {
  path: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
  isCurrent: boolean;
  isLocked: boolean;
  isDetached: boolean;
  changedFileCount: number;
  ahead: number;
  behind: number;
  lastCommitSubject: string | null;
  lastCommitDate: string | null;
  linkedProjectId: string | null;
  linkedProjectArchived: boolean;
};

/** Choices made in the merge-worktree dialog (squash, commit message and whether to remove the worktree afterwards), passed straight to the merge request. */
export type MergeWorktreeOptions = {
  squash: boolean;
  message: string;
  removeAfterMerge: boolean;
};

/** Choices made in the remove-worktree dialog (force removal and whether to delete the worktree's branch), passed straight to the remove request. */
export type RemoveWorktreeOptions = {
  force: boolean;
  deleteBranch: boolean;
};

/** Pre-computed lane geometry for one row of the history commit graph, telling the graph strip which rails to draw above, through and below that commit's dot. */
export type CommitGraphRow = {
  /** Lane the commit dot sits in. */
  nodeLane: number;
  /** Total lanes visible in this row — determines the strip width. */
  laneCount: number;
  /** A line arrives at the node from the row above (some child expects this commit). */
  hasTopContinuation: boolean;
  /** The node's own lane continues below toward its first parent. */
  hasParentContinuation: boolean;
  /** Extra top lanes that merge into the node (multiple children / branch tips joining). */
  inbound: number[];
  /** Bottom lanes branching out of the node toward its extra parents (merge commits). */
  outbound: number[];
  /** Lanes whose lines pass straight through this row untouched. */
  passThrough: number[];
  /** Every lane still active below this row — rails continue through expanded content. */
  bottomLanes: number[];
};

// ---------------------------

//----------------- MCP SERVERS ------------

/** The LLM provider whose MCP server configuration is being read or written; use it to key provider-specific MCP capabilities such as supported scopes and transports. */
export type McpProvider = LLMProvider;

/** Where an MCP server definition is stored - the user's global provider config, Claude's project-local config, or a project workspace config - and therefore which config file a read or write targets. */
export type McpScope = 'user' | 'local' | 'project';

/** How a client connects to an MCP server (a stdio subprocess, streamable HTTP, or SSE); use it to decide which connection fields of a server or form apply. */
export type McpTransport = 'stdio' | 'http' | 'sse';

/** A plain string-to-string map used for the MCP environment variables and HTTP headers that are edited as `KEY=value` lines and sent as objects. */
export type KeyValueMap = Record<string, string>;

// Internal MCP shape; `projectId` replaces the legacy `name` field from the
// projectName → projectId migration.
export type McpProject = {
  projectId: string;
  displayName?: string;
  fullPath?: string;
  path?: string;
};

/** One MCP server as it is currently configured for a provider, as returned by the MCP API and rendered in the settings server list. */
export type ProviderMcpServer = {
  provider: McpProvider;
  name: string;
  scope: McpScope;
  transport: McpTransport;
  /** Whether this installed connector is available to new conversations. */
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: KeyValueMap;
  cwd?: string;
  url?: string;
  headers?: KeyValueMap;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: KeyValueMap;
  workspacePath?: string;
  projectName?: string;
  projectDisplayName?: string;
};

/** The complete editable state of the MCP server form, covering the structured connection fields and the raw JSON import text; convert it with createMcpPayloadFromForm before sending it to the API. */
export type McpFormState = {
  name: string;
  scope: McpScope;
  workspacePath: string;
  transport: McpTransport;
  command: string;
  args: string[];
  env: KeyValueMap;
  cwd: string;
  url: string;
  headers: KeyValueMap;
  envVars: string[];
  bearerTokenEnvVar: string;
  envHttpHeaders: KeyValueMap;
  importMode: McpImportMode;
  jsonInput: string;
};

/** The request body sent when creating or updating a provider's MCP server, built from McpFormState so only the fields valid for the chosen transport are included. */
export type UpsertProviderMcpServerPayload = {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  workspacePath?: string;
  command?: string;
  args?: string[];
  env?: KeyValueMap;
  cwd?: string;
  url?: string;
  headers?: KeyValueMap;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: KeyValueMap;
};

/** Whether the MCP server form is being filled in field by field or pasted in as raw JSON, which selects the form's input mode. */
type McpImportMode = 'form' | 'json';

// ---------------------------

//----------------- PLUGINS ------------

/** A typed installed extension, shared by the unified list and its card renderer. */
export type SettingsExtensionItem =
  | { id: string; kind: 'plugin'; name: string; description: string; enabled: boolean; source: Plugin }
  | { id: string; kind: 'mcp'; name: string; description: string; enabled: boolean; source: ProviderMcpServer }
  | { id: string; kind: 'skill'; name: string; description: string; enabled: boolean; source: ProviderSkill }
  /** A skill or MCP server a ClaudeWeb plugin adds to Claude; `source` is that plugin. On while the plugin and its permission are. */
  | { id: string; kind: 'provided'; providedKind: 'mcp' | 'skill'; name: string; description: string; enabled: boolean; source: Plugin };

/** Supported UI placement slots for ClaudeWeb plugins. */
export type PluginSlot = 'tab' | 'background' | 'overlay' | 'settings';

/** Appearance font dropdown targets a plugin font can register into. */
export type PluginFontTarget = 'ui' | 'chat';

/** Generic CSS fallback family appended after a plugin-provided font family. */
export type PluginFontFallback = 'serif' | 'sans-serif' | 'monospace' | 'system-ui';

/** Font style descriptor for a plugin `@font-face` / `FontFace` source. */
export type PluginFontStyle = 'normal' | 'italic' | 'oblique';

/** CSS font-display strategy for a plugin font face. */
export type PluginFontDisplay = 'auto' | 'block' | 'swap' | 'fallback' | 'optional';

/** Single font file source declared by a font plugin. */
export type PluginFontFaceSpec = {
  src: string;
  weight?: string;
  style?: PluginFontStyle;
  unicodeRange?: string;
  display?: PluginFontDisplay;
};

/** Declarative font entry in `manifest.json` (`fonts-v1`). */
export type PluginFontManifestEntry = {
  id: string;
  label: string;
  family: string;
  targets: PluginFontTarget[];
  fallback: PluginFontFallback;
  faces: PluginFontFaceSpec[];
};

/** Runtime font registration payload accepted by `host.fonts.register(...)`. */
export type PluginFontRegistration = {
  id: string;
  label: string;
  family: string;
  targets?: PluginFontTarget[];
  fallback?: PluginFontFallback;
  faces: PluginFontFaceSpec[];
};

/** Optional configuration for a plugin's custom panel opened from Settings > Plugins. */
export type PluginPanelConfig = {
  title?: string;
  mode: 'drawer' | 'modal';
  width: number;
};

/** Host metadata returned alongside installed plugins for capability probing. */
export type PluginHostInfo = {
  version: string;
  apiVersion: number;
  capabilities: string[];
  activeBackgroundPlugin: string | null;
};

/** Non-sensitive visual settings for one theme slot on the login screen. */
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

/** Public login-screen appearance snapshot served by GET /api/public/appearance. */
export type PublicAppearanceState = {
  schema: 1;
  enabled: boolean;
  revision: string;
  mode: 'single' | 'per-theme';
  slots: Partial<Record<'default' | 'warm' | 'light' | 'dark', PublicAppearanceSlot>>;
};

/** An installed ClaudeWeb plugin's manifest and runtime status (entry point, slots, permissions, enabled and server-running flags); always import this type explicitly from `@/shared/types`, because `Plugin` is also a DOM global and an unimported reference silently resolves to that instead. */
export type PluginQueryUsage = { calls: number; failures: number; refused: number; lastAt: number | null; running: number };

export type Plugin = {
  name: string;
  displayName: string;
  version: string;
  description: string;
  author: string;
  icon: string;
  type: 'react' | 'module';
  slot: PluginSlot | null;
  slots?: PluginSlot[];
  fonts?: PluginFontManifestEntry[];
  manifestVersion?: number;
  minPluginApi?: number;
  requiredCapabilities?: string[];
  panel?: PluginPanelConfig | null;
  publicAppearance?: boolean;
  compatible?: boolean;
  incompatibilityReason?: string | null;
  activeBackground?: boolean;
  overlayOrder?: number | null;
  entry: string | null;
  server: string | null;
  permissions: string[];
  enabled: boolean;
  serverRunning: boolean;
  serverError?: string | null;
  serverCircuitOpen?: boolean;
  /** `claude.query` use since the server started; present when the plugin declares `claude:query`. */
  queryUsage?: PluginQueryUsage;
  dirName: string;
  bundled?: boolean;
  repoUrl: string | null;
  /** Enforced permissions the user has granted (subset of `permissions`). */
  grantedPermissions?: string[];
  /** Declared, grantable permissions that are not granted yet. */
  pendingPermissions?: string[];
  /** Loaded in place from a developer directory (hot reload, never copied or deleted). */
  dev?: boolean;
  devPath?: string | null;
  /** API v3: views, commands, shortcuts and themes declared in `manifest.contributes`. */
  contributes?: PluginContributes;
  /** Language codes the plugin ships in `locales/<code>.json`. */
  locales?: string[];
  /** View ids the user hid in Settings. */
  hiddenViews?: string[];
  /** Shortcuts the user rebound (a chord) or turned off (`null`), by command id. */
  keybindingOverrides?: Record<string, string | null>;
  /** Settings the plugin declares (`configSchema`), shown as a form by ClaudeWeb. */
  configSchema?: PluginConfigSchema | null;
  /** Services the plugin offers to other plugins (`provides`). */
  provides?: PluginProvidedService[];
  /** Plugins this one needs, as semver ranges by plugin name. */
  dependencies?: Record<string, string>;
  /** Whether each dependency is installed in a fitting version and enabled. */
  dependencyState?: PluginDependencyState[];
  /** Where the plugin was installed from (`null` for bundled and developer plugins). */
  source?: PluginInstallSource | null;
  sourceLabel?: string | null;
  /** Installed from a git tag, branch or commit: Update keeps that ref. */
  pinned?: boolean;
  /** What the plugin adds to Claude Code itself (API v3, Phase C). */
  agent?: PluginAgentContributions;
  /** Commands, subagents, skills and MCP servers of its native Claude Code plugin folder. */
  claudeInventory?: ClaudePluginInventory | null;
  /** False when the user left its system prompt text out (Details > Contributions). */
  systemPromptEnabled?: boolean;
  /** `projects`: its agent contributions apply only in `agentProjects` and the folders inside them. */
  agentScope?: 'global' | 'projects';
  agentProjects?: string[];
};

export type PluginAgentContributions = {
  /** `scope` is what the manifest declares; `Plugin.agentScope` is what applies. */
  claudePlugin: { path: string; scope?: 'global' | 'projects' } | null;
  hooks: Array<{ event: string; matcher: string | null; timeoutMs: number; onError: 'allow' | 'deny' }>;
  tools: Array<{ name: string; description: string }>;
  systemPromptAppend: string;
};

export type PluginInstallSource =
  | { kind: 'git'; url: string; ref: string | null; directory: string | null }
  | { kind: 'npm'; spec: string; package: string; range: string | null }
  | { kind: 'archive'; filename: string | null };

export type PluginConfigField = {
  key: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  title: string | null;
  description: string | null;
  /** Prefix of `<prefix>.title` / `<prefix>.description` in the plugin's language packs. */
  i18n: string | null;
  required: boolean;
  default?: unknown;
  enum?: Array<string | number>;
  minimum?: number;
  maximum?: number;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: 'uri' | 'email' | 'color' | 'date';
  items?: { type: 'string' | 'number' | 'integer'; enum: Array<string | number> };
  maxItems?: number;
  properties?: PluginConfigField[];
  secret: boolean;
  widget: 'color' | 'slider' | 'textarea' | 'password' | 'file' | null;
};

export type PluginConfigSchema = {
  title: string | null;
  description: string | null;
  fields: PluginConfigField[];
};

/** A plugin's settings as the browser sees them: secret values are never included. */
export type PluginPublicConfig = {
  schema: PluginConfigSchema;
  values: Record<string, unknown>;
  /** For each secret setting, whether it has a value. */
  secrets: Record<string, boolean>;
  missingRequired: string[];
  revision: number;
  updatedAt: number | null;
};

export type PluginConfigChange = { revision: number; keys: string[] };

export type PluginProvidedService = {
  name: string;
  version: string;
  description: string | null;
  server: boolean;
  maxRequestBytes: number;
};

export type PluginDependencyState = {
  name: string;
  range: string;
  status: 'ok' | 'missing' | 'version' | 'disabled';
  installedVersion: string | null;
  /** Install confirmation only: an added index has a fitting version to install as well. */
  offer?: { indexUrl: string; version: string } | null;
};

/** A dependency the user chose to install along with a plugin (from the index that offers it). */
export type PluginDependencyChoice = { name: string; indexUrl: string; status: PluginDependencyState['status'] };

/** Commands, subagents, skills, MCP servers and hooks of a native Claude Code plugin folder. */
export type ClaudePluginInventory = {
  name: string | null;
  commands: string[];
  agents: string[];
  skills: string[];
  mcpServers: string[];
  hooks: boolean;
};

/** What the install confirmation shows; nothing from the source has run yet. */
export type PluginInstallReview = {
  id: string;
  expiresAt: number;
  /** The source as one line (URL with `#ref`, `npm:` spec, or upload name). */
  source: string;
  plugin: {
    name: string;
    displayName: string;
    description: string;
    version: string;
    author: string;
    icon: string;
    permissions: string[];
    server: boolean;
    entry: boolean;
    slots: string[];
    views: string[];
    commands: number;
    themes: number;
    provides: string[];
    configFields: number;
    agent: {
      claudePlugin: ClaudePluginInventory | null;
      hooks: string[];
      tools: string[];
      systemPromptAppend: string;
    };
  };
  build: { installsDependencies: boolean; buildScript: string | null };
  dependencies: PluginDependencyState[];
};

/** A plugin listed by an index the user added. */
export type PluginIndexPlugin = {
  name: string;
  displayName: string | Record<string, string>;
  description: string | Record<string, string>;
  icon: string | null;
  source: string;
  directory: string | null;
  version: string;
  minPluginApi: number;
  permissions: string[];
  tags: string[];
  author: string | null;
  homepage: string | null;
  dependencies: Record<string, string>;
  indexUrl: string;
  installedVersion: string | null;
  updateAvailable: boolean;
  compatible: boolean;
  missingDependencies: Array<{ name: string; range: string; available: boolean }>;
  /** Git sources pinned to a full commit; installed only at it. */
  commit?: string | null;
  /** npm sources pinned to a digest; checked before unpacking. */
  integrity?: string | null;
  /** The entry names a commit or digest. */
  pinned?: boolean;
};

export type PluginIndexListing = {
  indexes: Array<{ url: string; name: string | null; ok: boolean; error: string | null; fetchedAt: number | null; count: number }>;
  plugins: PluginIndexPlugin[];
};

/** What a plugin hands to `host.services.provide`: an object of functions (or any value). */
export type PluginServiceImplementation = Record<string, unknown>;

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

export type PluginViewContribution = {
  id: string;
  slot: PluginViewSlotName;
  key: string | null;
  order: number;
  title: string;
  icon: string | null;
  when: string | null;
};

export type PluginCommandContribution = {
  id: string;
  title: string;
  category: string | null;
  icon: string | null;
  when: string | null;
};

export type PluginKeybindingContribution = {
  command: string;
  key: string;
  mac: string | null;
  when: string | null;
};

export type PluginThemeContribution = {
  id: string;
  label: string;
  base: 'warm' | 'light' | 'dark';
  tokens: Record<string, string>;
};

export type PluginContributes = {
  views: PluginViewContribution[];
  commands: PluginCommandContribution[];
  keybindings: PluginKeybindingContribution[];
  themes: PluginThemeContribution[];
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

/** What a plugin's entry exports under `views[id]` for each declared view. */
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

export type PluginPermissionState = {
  declared: string[];
  granted: string[];
  pending: string[];
};

export type PluginLogEntry = {
  seq: number;
  timestamp: number;
  stream: 'stdout' | 'stderr' | 'host' | 'client';
  level: 'info' | 'warn' | 'error';
  text: string;
};

export type PluginServerStorageEntry = {
  key: string;
  exists: boolean;
  value: unknown;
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
  revision: number;
  deleted: boolean;
};

/** WebSocket frames the host sends about plugins (`kind: 'plugin_host'`). */
export type PluginHostFrame =
  | { kind: 'plugin_host'; event: 'dev_reload'; pluginName: string; scopes: Array<'frontend' | 'server' | 'manifest'>; files: string[] }
  | { kind: 'plugin_host'; event: 'permissions_changed'; pluginName: string }
  | { kind: 'plugin_host'; event: 'storage_changed'; pluginName: string; key: string; revision: number; deleted: boolean };

/** Lifecycle state of a frontend plugin module managed by GlobalPluginsRunner. */
export type PluginRuntimeState = {
  status: 'idle' | 'loading' | 'active' | 'deactivating' | 'failed';
  error: string | null;
  bootBlocked?: boolean;
};

/** Normalized per-session run state exposed to plugins via host.events. */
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

/** A notification from a plugin: `body` up to 300 characters, `title` up to 80; the same `tag` replaces the previous one. */
export type PluginNotification = { body: string; title?: string; sessionId?: string; tag?: string };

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
  surfaceOpacity: number;
  glassBlurPx: number;
  /** Optional adaptive glass tone: 'dark' forces luminous light text + smoked dark glass; 'light' uses bright frosted glass + dark text; 'auto' follows ClaudeWeb's current theme. */
  tone?: 'auto' | 'dark' | 'light';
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
  fonts: {
    register: (font: PluginFontRegistration) => () => void;
    unregister: (id: string) => void;
    clearAll: () => void;
  };
  surface?: {
    setWallpaperVars: (vars: PluginWallpaperSurfaceVars) => void;
    clear: () => void;
  };
  /** API v3: what the user has granted this plugin. Enforced on the server for backend and browser calls alike. */
  permissions?: {
    readonly declared: readonly string[];
    readonly granted: readonly string[];
    readonly pending: readonly string[];
    has: (permission: string) => boolean;
  };
  storage: {
    get: <T = unknown>(key: string) => T | null;
    set: (key: string, value: unknown) => void;
    remove: (key: string) => void;
    /** API v3, present only when `storage:server` is granted: a key-value store kept on the server and shared across devices. */
    server?: {
      list: () => Promise<PluginServerStorageListing>;
      get: <T = unknown>(key: string) => Promise<PluginServerStorageEntry & { value: T | null }>;
      set: (key: string, value: unknown, options?: { ifRevision?: number }) => Promise<{ key: string; revision: number; updatedAt: number }>;
      delete: (key: string, options?: { ifRevision?: number }) => Promise<{ key: string; deleted: boolean }>;
      onChange: (cb: (change: PluginServerStorageChange) => void) => () => void;
    };
  };
  /** API v3: writes to this plugin's log, shown in Settings > Extensions > Details > Logs. */
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  publicAppearance?: {
    uploadMedia: (data: Blob | ArrayBuffer | Uint8Array, contentType?: string) => Promise<{ hash: string; mimeType: string; bytes: number }>;
    publish: (payload: Omit<PublicAppearanceState, 'schema' | 'revision'>) => Promise<{ appearance: PublicAppearanceState }>;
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
    t: (key: string, vars?: Record<string, string | number>) => string;
  };
  /** API v3 (`themes-v1`): read and override the host's design tokens. Overrides end when the plugin stops. */
  theme?: {
    tokens: () => Record<string, string>;
    override: (tokens: Record<string, string>) => () => void;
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
   * `notifications-v1`: present with `notifications`. Sent through the channels the user turned on
   * (web push, desktop), titled with the plugin's name; at most 10 a minute.
   */
  notifications?: {
    send: (notification: PluginNotification) => Promise<{ sent: true }>;
  };
  /**
   * `composer-api-v1`: present with `chat:write` or `chat:read`. The chat composer on screen now:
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
    get: () => Promise<PluginPublicConfig>;
    /** A value sets a setting, `null` resets it to its default. */
    set: (values: Record<string, unknown>) => Promise<PluginPublicConfig>;
    onChange: (cb: (change: PluginConfigChange) => void) => () => void;
  };
  /** API v3 (`services-v1`): share objects between plugins in the page. */
  services?: {
    /** Offers a service named in the manifest's `provides`; withdrawn when the plugin stops or on the returned dispose. */
    provide: (name: string, implementation: PluginServiceImplementation) => () => void;
    /** The service, or null when no running plugin offers it. */
    get: <T = PluginServiceImplementation>(name: string) => T | null;
    /** Waits until the service is offered (rejects after `timeoutMs`, default 10 s). */
    whenAvailable: <T = PluginServiceImplementation>(name: string, options?: { timeoutMs?: number }) => Promise<T>;
    /** Called with the service now (when offered) and each time it is offered again. */
    onAvailable: <T = PluginServiceImplementation>(name: string, cb: (service: T, provider: string) => void) => () => void;
    onUnavailable: (name: string, cb: () => void) => () => void;
  };
};

export type ClaudeWebPluginModule = {
  /** API v3: implementations of the views declared in `contributes.views`, by view id. */
  views?: Record<string, PluginViewImplementation>;
  activate?: (host: PluginHostApi) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
  mountLayer?: (slot: 'background' | 'overlay', container: HTMLElement, host: PluginHostApi) => void | Promise<void>;
  unmountLayer?: (slot: 'background' | 'overlay', container: HTMLElement) => void | Promise<void>;
  mountSettings?: (container: HTMLElement, host: PluginHostApi) => void | Promise<void>;
  unmountSettings?: (container: HTMLElement) => void | Promise<void>;
  mount?: (container: HTMLElement, host: PluginHostApi) => void | Promise<void>;
  unmount?: (container: HTMLElement) => void | Promise<void>;
};

// ---------------------------

//----------------- PRD EDITOR ------------

/** The PRD document the PRD editor should open, describing either an existing file to load (by path or inline content) or a blank draft to start from. */
export type PrdEditorFile = {
  name?: string;
  path?: string;
  // DB projectId used to resolve the project path when fetching file content.
  projectId?: string;
  content?: string;
  isExisting?: boolean;
};

/** A PRD already stored in a project's TaskMaster docs folder, used to detect filename collisions before saving and to load a previously written PRD. */
export type ExistingPrdFile = {
  name: string;
  content?: string;
  isExisting?: boolean;
  [key: string]: unknown;
};

// ---------------------------

//----------------- PROJECT CREATION WIZARD ------------

/** The one-based index of the step currently shown by the project-creation wizard: 1 configures the workspace, 2 reviews it before creation. */
export type WizardStep = 1 | 2;

/** How the project-creation wizard authenticates a GitHub clone: reuse a 'stored' credential, enter a 'new' token, or use 'none' and rely on public access or an SSH key. */
export type TokenMode = 'stored' | 'new' | 'none';

/** One filesystem directory returned by the browse-filesystem endpoint, used to populate workspace-path autocomplete and the folder browser. */
export type FolderSuggestion = {
  name: string;
  path: string;
  type?: string;
};

/** A stored GitHub token credential as returned by the credentials endpoint, listed so the user can pick which token authenticates a clone. */
export type GithubTokenCredential = {
  id: number;
  credential_name: string;
  is_active: boolean;
};

/** The full set of user-entered values carried across the project-creation wizard's steps, owned by ProjectCreationWizard and passed down to each step. */
export type WizardFormState = {
  workspacePath: string;
  githubUrl: string;
  tokenMode: TokenMode;
  selectedGithubToken: string;
  newGithubToken: string;
};

// ---------------------------

//----------------- PROJECT WORKSPACE ------------

/** The shared WebSocket connection and its send function, threaded through the workspace tree so descendants can exchange live session messages. */
export type RealtimeProps = {
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
};

/** Everything the project workspace shell and its regions need from the route: the realtime connection plus the current viewport mode and the router's navigate function. */
export type ProjectWorkspaceShellProps = RealtimeProps & {
  isMobile: boolean;
  navigate: NavigateFunction;
};

// ---------------------------

//----------------- PROVIDER AUTHENTICATION ------------

/** Reported by the server when an ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN is taking precedence over a still-valid `claude /login` subscription, so every request is billed pay-as-you-go to the key; says which variable won, where it was found (the fix differs: restart after unsetting a process env var, or edit the `env` block of ~/.claude/settings.json) and the bypassed account's email when the credentials file records one. Rendered as a warning by the settings account view. */
export type ProviderAuthSubscriptionOverride = {
  variable: 'ANTHROPIC_API_KEY' | 'ANTHROPIC_AUTH_TOKEN';
  source: 'process_env' | 'settings_file';
  subscriptionEmail: string | null;
};

/** Sign-in state of one LLM provider CLI - whether it is authenticated, the account email and method, plus in-flight loading and error state - polled by the provider-auth module and rendered by the settings and onboarding account views. `subscriptionOverride` is only present when an API key is bypassing a valid subscription login. */
export type ProviderAuthStatus = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error: string | null;
  loading: boolean;
  subscriptionOverride?: ProviderAuthSubscriptionOverride;
  /** Known plan or seat of the active Claude subscription, for the account menu heading. */
  subscription?: 'free' | 'pro' | 'max' | 'team' | 'enterprise' | 'standard' | 'premium';
  /** Version the provider's CLI printed for `--version`; null when unknown, absent until the server has answered. */
  installedVersion?: string | null;
};

/** The authentication state of every CLI provider at once, keyed by LLMProvider, so onboarding and settings can render each provider's connected, loading and error state from one object returned by useProviderAuthStatus. */
export type ProviderAuthStatusMap = Record<LLMProvider, ProviderAuthStatus>;

// ---------------------------

//----------------- PROVIDER CLI VERSION ------------

/** One provider CLI's version state from `GET /api/providers/:provider/cli`: the installed version, the newest npm release (null when the CLI is not on npm or the registry did not answer), the command the update action runs, or why there is none ('bundled': it ships with ClaudeWeb; 'platform': the hosting platform manages it), whether an update run is going on, and the most recent finished run since the server started. A page that sees `updateInProgress` polls until it turns false and then shows `lastUpdate` as that run's result. Loaded by useProviderCliVersion and rendered by the settings account view. */
export type ProviderCliStatus = {
  provider: LLMProvider;
  installed: boolean;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  updateCommand: string | null;
  updateUnavailableReason: 'bundled' | 'platform' | null;
  updateInProgress: boolean;
  lastUpdate: ProviderCliUpdateResult | null;
};

/** What one run of a CLI's own updater did, from `POST /api/providers/:provider/cli/update`: the command, its exit code (null when it could not start or timed out), the tail of its output, the version before and after, and why it failed (null when neither the exit code nor the output reports a failure). Returned by useProviderCliVersion and rendered by the settings account view. */
export type ProviderCliUpdateResult = {
  provider: LLMProvider;
  command: string;
  exitCode: number | null;
  output: string;
  previousVersion: string | null;
  installedVersion: string | null;
  failure: 'permission_denied' | 'timed_out' | 'failed' | null;
};

// ---------------------------

//----------------- QUICK SETTINGS PANEL ------------

/** Identifier of a boolean user preference exposed in the quick settings panel; use it as the key when reading or writing one preference. */
export type PreferenceToggleKey =
  | 'showRawParameters'
  | 'showThinking'
  | 'sendByCtrlEnter';

/** The full set of quick settings booleans keyed by PreferenceToggleKey, held together so the panel can read every toggle from one object. */
export type QuickSettingsPreferences = Record<PreferenceToggleKey, boolean>;

/** Which content area the quick settings panel is showing: 'settings' (preference toggles) or 'commands' (slash-command list); persisted with the pin state and used by the tab bar and the panel view. */
export type QuickSettingsTab = 'settings' | 'commands';

/** Inline style for the quick settings drag handle, produced by the drag hook from the stored handle position and applied by the handle component. */
export type QuickSettingsHandleStyle = CSSProperties;

// ---------------------------

//----------------- SETTINGS ------------

/** The per-provider agent context the agents settings tab builds once and hands to each of its sections. */
export type AgentContextByProvider = Record<AgentProvider, AgentContext>;

/** The per-provider data the agents settings tab hands to its sections: that provider's auth status and the callback that starts its login flow. */
export type AgentContext = {
  authStatus: ProviderAuthStatus;
  onLogin: () => void;
};

/** Identifier of a top-level section in the settings dialog; use it whenever a tab is stored, compared or requested so deep links, the sidebar and the command palette all agree on the same set of names. */
/** `plugin:<plugin>:<view>` is a settings page a plugin adds (`settings.section`). */
export type SettingsMainTab = 'agents' | 'appearance' | 'usage' | 'claude' | 'tasks' | 'notifications' | 'plugins' | 'backup' | 'about' | `plugin:${string}`;

//----------------- CLAUDEWEB UPDATE ------------
/** Progress the root updater writes while it installs a ClaudeWeb version (shown on Settings > About). */
export type ClaudeWebUpdateState = 'idle' | 'queued' | 'checking' | 'downloading' | 'installing' | 'restarting' | 'done' | 'failed';

/** `GET /api/claudeweb-update/status`: installed prebuilt version and the updater's last progress. */
export type ClaudeWebUpdateStatus = {
  supported: boolean;
  installed: string | null;
  status: { state: ClaudeWebUpdateState; version?: string; error?: string; updated_at?: number };
};

/** One newer version from `POST /api/claudeweb-update/check`. */
export type ClaudeWebAvailableVersion = {
  version: string;
  notes: string;
  compatible: boolean;
  download_bytes: number;
};

/** `POST /api/claudeweb-update/check`: what this server can install, newest first. */
export type ClaudeWebUpdateCheck = {
  installed: string | null;
  latest: string | null;
  newer: ClaudeWebAvailableVersion[];
  /** Opt-in encrypted releases, excluded from public update notifications. Absent on older servers. */
  previews?: ClaudeWebAvailableVersion[];
};

//----------------- BACKUP & RESTORE ------------
/** Server-side step of one backup import, as reported by `GET /api/backup/imports/:id`. */
export type BackupImportState = 'uploading' | 'uploaded' | 'reading' | 'password' | 'ready' | 'importing' | 'done' | 'failed';

/** Where an imported archive came from: a ClaudeWeb export or a user's local `~/.claude` folder. */
export type BackupSourceKind = 'claudeweb' | 'local-claude';

/** One selectable destination on this server when importing a local Claude Code folder. */
export type BackupAvailableTarget = {
  path: string;
  name: string;
  kind: 'chat' | 'project';
};

/** One project (Claude transcript folder) in an import preview; `id` is sent back to choose it. */
export type BackupPreviewProject = {
  id: string;
  name: string;
  path: string | null;
  pathExists: boolean;
  sessionCount: number;
  existingSessionCount: number;
  newBytes: number;
  /** Project files in the backup that do not exist here yet (0 when the backup has none). */
  fileCount: number;
  fileBytes: number;
  /** Original Windows/macOS/Linux folder path recorded in a local `.claude` archive. */
  sourcePath?: string | null;
  /** Project memory files (`memory/*.md`) discovered inside this folder. */
  memoryCount?: number;
  /** Recommended server destination path for a local `.claude` project. */
  defaultTargetPath?: string | null;
  /** How `defaultTargetPath` was classified (`chat`, an existing server folder, or a new `~/imported/<name>` folder). */
  targetKind?: 'chat' | 'existing' | 'imported';
};

/** What a backup contains and what an import would add, shown before anything is written. */
export type BackupPreview = {
  /** Whether this archive is a ClaudeWeb backup or a raw local `~/.claude` archive. */
  sourceKind?: BackupSourceKind;
  createdAt: string | null;
  sourceHome: string | null;
  /** Set when the backup came from another home folder, such as WebDesktop's /home/wdguest. */
  relocation: { from: string; to: string } | null;
  /** Plugins installed where the backup was made; reinstalled from their sources, never copied. */
  plugins?: Array<{ name: string; displayName: string | null; repoUrl: string; enabled: boolean; installed: boolean }>;
  /** Selectable destination targets on this server for local `.claude` imports (Chat + existing projects). */
  availableTargets?: BackupAvailableTarget[];
  /** Number of non-whitelist files (credentials, caches, logs, symlinks) safely skipped in a local `.claude` archive. */
  ignoredFileCount?: number;
  encrypted: boolean;
  projects: BackupPreviewProject[];
  sharedNewBytes: number;
  freeBytes: number;
};

/** Counts reported after an import finished. */
export type BackupImportResult = {
  restoredSessions: number;
  skippedExistingSessions: number;
  restoredFiles: number;
  skippedExistingFiles: number;
  /** Rows the import added; only the counts the settings page reports are typed. */
  database?: { artefacts?: number };
};

/** Full status of one import, used by the settings backup hook and the backup tab. */
export type BackupImportStatus = {
  importId: string;
  state: BackupImportState;
  size: number;
  received: number;
  encrypted: boolean | null;
  error: { code: string; message: string } | null;
  progress: { processedBytes: number; totalBytes: number } | null;
  preview: BackupPreview | null;
  result: BackupImportResult | null;
  /** Populated when an import fails partway through after safely saving some sessions/files. */
  partialResult?: BackupImportResult | null;
  /** True when the archive is still intact on the server and can be retried without re-uploading. */
  canRetry?: boolean;
};

// ---------------------------

/** The coding-agent CLI a settings screen is configuring, aliasing LLMProvider so agent-scoped settings read as being about an agent rather than a chat model. */
export type AgentProvider = LLMProvider;

/** One category of per-agent configuration in the agents settings tab (account, permissions, MCP servers or skills); use it to key which panel the tab renders. */
export type AgentCategory = 'account' | 'permissions' | 'mcp' | 'skills';

/** A project as the settings dialog needs it - a required identifier in `name` plus optional display name and paths - passed down to the MCP and skills panels so they can scope configuration to a project. */
export type AgentSettingsProject = {
  name: string;
  displayName?: string;
  fullPath?: string;
  path?: string;
};

/** Claude's persisted permission settings: the allowed and disallowed tool patterns and whether permission prompts are skipped; read and written as one unit by the settings controller. */
export type ClaudePermissionsState = {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
};

/** One of the Claude CLI's own settings files (the user's ~/.claude/settings.json or the administrator-managed file) and the permission rules it adds on top of ClaudePermissionsState; served read-only by the server, never edited in the app. `missing` and `invalid` files carry empty rule lists. */
export type ClaudeSettingsPermissionSource = {
  scope: 'user' | 'managed';
  path: string;
  status: 'ok' | 'missing' | 'invalid';
  allow: string[];
  deny: string[];
  ask: string[];
};

/** The user's notification settings, grouped into delivery channels (in-app, web push, desktop, sound) and the events that trigger them; mirrors the payload of the notification preferences API. */
export type NotificationPreferencesState = {
  channels: {
    inApp: boolean;
    webPush: boolean;
    desktop: boolean;
    sound: boolean;
  };
  events: {
    actionRequired: boolean;
    stop: boolean;
    error: boolean;
  };
};

/** The code editor display preferences shown in the appearance tab (word wrap, minimap, line numbers and font size), stored together as one server-backed `codeEditorSettings` preference. */
export type CodeEditorSettingsState = {
  wordWrap: boolean;
  showMinimap: boolean;
  lineNumbers: boolean;
  fontSize: string;
};

// ---------------------------

//----------------- SETTINGS CREDENTIALS ------------

/** One stored ClaudeWeb API key as the server returns it, in snake_case, including its masked key, creation and last-used timestamps and active flag; render it, do not rebuild it. */
export type ApiKeyItem = {
  id: string;
  key_name: string;
  api_key: string;
  created_at: string;
  last_used?: string | null;
  is_active: boolean;
};

/** A freshly issued API key in camelCase, the only time the full secret is available; show it once and then fall back to the stored ApiKeyItem. */
export type CreatedApiKey = {
  id: string;
  keyName: string;
  apiKey: string;
  createdAt?: string;
};

/** One stored GitHub credential as the server returns it, in snake_case, carrying its name, optional description, creation timestamp and active flag - never the token itself. */
export type GithubCredentialItem = {
  id: string;
  credential_name: string;
  description?: string | null;
  created_at: string;
  is_active: boolean;
};

// ---------------------------

//----------------- SHELL ------------

/** Handle returned when touch text-selection is installed on an xterm terminal; call updateHandles after the terminal reflows and dispose when tearing the terminal down. */
export type MobileTerminalSelectionManager = {
  dispose: () => void;
  updateHandles: () => void;
};

// ---------------------------

//----------------- SIDEBAR ------------

/** The complete project-list state and callback bundle the sidebar assembles once and threads down through its project list, project rows and session rows. */
/**
 * What a session row needs to draw its state and act on the session, named once
 * so the two lists that render a row — Projects and Conversations — cannot fall
 * out of step, and so a call site passes one prop instead of nine.
 *
 * SidebarProjectListProps composes it rather than restating it; it was already
 * carrying every member.
 */
export type SessionRowActions = {
  /** The rename currently open anywhere in the sidebar, or null. */
  activeRename: ActiveSidebarRename | null;
  /** Sessions with a run in flight or background work: they count as running; the former also show a spinner and hide destructive actions. */
  activeSessions: ReadonlySet<string>;
  /** The subset of `activeSessions` that only has background tasks running, which show the purple dot instead of the spinner. */
  backgroundSessionIds: ReadonlySet<string>;
  /** Sessions waiting on the user, which show the amber dot. */
  attentionSessionIds: ReadonlySet<string>;
  onRenameDraftChange: (draft: string) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectId: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  /** Branches a session into an independent one. Rows hide it for providers that cannot. */
  onForkSession?: (session: SessionWithProvider) => void;
};

export type SidebarProjectListProps = SessionRowActions & {
  projects: Project[];
  filteredProjects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  isLoading: boolean;
  loadingProgress: LoadingProgress | null;
  isProjectExpanded: (projectId: string) => boolean;
  initialSessionsLoaded: Set<string>;
  currentTime: Date;
  deletingProjects: Set<string>;
  tasksEnabled: boolean;
  mcpServerStatus: MCPServerStatus;
  getProjectSessions: (project: Project) => SessionWithProvider[];
  onLoadMoreSessions: (projectId: string) => void;
  loadingMoreProjects: Set<string>;
  isProjectStarred: (projectId: string) => boolean;
  onToggleProject: (projectId: string) => void;
  onProjectSelect: (project: Project) => void;
  onToggleStarProject: (projectId: string) => void;
  onStartEditingProject: (project: Project) => void;
  onCancelEditingProject: () => void;
  onSaveProjectName: (projectId: string, nextName: string) => void;
  onDeleteProject: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onNewSession: (project: Project) => void;
  /** The project whose session list is in bulk-selection mode and the rows ticked in it, or null while no list is selecting. */
  sessionSelection: SidebarSessionSelection | null;
  /** Enters bulk-selection mode for one project, or replaces its ticked rows (used by "Select all" and "Clear"). */
  onSetSessionSelection: (selection: SidebarSessionSelection) => void;
  /** Ticks or unticks one row; takes the owning projectId so a memoized row can bind itself without a per-row closure. */
  onToggleSessionSelected: (projectId: string, sessionId: string) => void;
  /** Leaves bulk-selection mode, discarding the ticked rows. */
  onCancelSessionSelection: () => void;
  /** Opens the bulk delete confirmation for the ids the list resolved as still deletable. */
  onDeleteSelectedSessions: (sessionIds: string[]) => void;
  t: TFunction;
};

/**
 * The colour theme the user selected, persisted as the `theme` preference.
 *
 * `light` and `dark` pin the appearance; `system` follows the operating
 * system's light/dark setting and keeps following it while the app is open.
 * `system` is the default, and is also what an unrecognised stored value
 * resolves to.
 */
export type ThemeMode = 'warm' | 'light' | 'dark' | 'system';

//----------------- INTEGRATED WORKSPACE EXPERIENCE ------------
/** Chat uses the user's home directory; project and research modes run in a chosen repository. */
export type WorkspaceMode = 'chat' | 'project' | 'research';
/** Defaults applied to an unsent conversation in one workspace mode. Unset fields inherit the last used choice. */
export type NewConversationDefaults = {
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
};
/** User-owned session classification and pins, persisted through the preferences API. */
export type WorkspaceSessionPreferences = {
  chatSessionIds: string[];
  researchSessionIds: string[];
  researchProjectIds?: string[];
  pinnedSessionIds: string[];
};
/** Why the standalone chat workspace could not be prepared; the workspace shows the matching message. */
export type WorkspaceHomeError = 'chatWorkspaceUnavailable';
/** File formats a conversation can be downloaded as: a self-contained page, Markdown, or raw JSON. */
export type TranscriptExportFormat = 'html' | 'markdown' | 'json';
/**
 * What the open conversation lets the workspace header do with it. Registered by the
 * chat transcript while it has messages, and cleared when it unmounts or empties.
 */
export type TranscriptActions = {
  /** Copies the whole conversation to the clipboard as Markdown. */
  copy: () => Promise<void>;
  /** Downloads the whole conversation in the given format. */
  download: (format: TranscriptExportFormat) => Promise<void>;
};
/** Shared workspace navigation and real context usage consumed by sidebar, chat and inspector. */
export type WorkspaceExperience = WorkspaceSessionPreferences & {
  mode: WorkspaceMode;
  home: boolean;
  /** The Scheduled tasks page fills the main area instead of a chat. */
  scheduledTasksOpen: boolean;
  openScheduledTasks: () => void;
  /** The Research template library fills the main area instead of a conversation. */
  researchLibraryOpen: boolean;
  openResearchLibrary: () => void;
  /** Opens a new Research landing page with `text` already typed in its composer. */
  startResearchWithDraft: (text: string, options?: { webSearch?: boolean; templateId?: string | null }) => void;
  /** Template selected on New Research or Library; materialized into a persisted step plan once the session is created. */
  pendingResearchTemplateId: string | null;
  setPendingResearchTemplateId: (templateId: string | null) => void;
  consumePendingResearchTemplateId: () => string | null;
  /** Whether built-in web search (WebSearch/WebFetch) is enabled in Research conversations. */
  researchWebSearch: boolean;
  setResearchWebSearch: (enabled: boolean) => void;
  /** The standalone plugin manager fills the main area without opening Settings. */
  pluginsOpen: boolean;
  openPlugins: () => void;
  /** The Artefacts page (or one artefact's editor) fills the main area. */
  artefactsOpen: boolean;
  openArtefacts: () => void;
  /** The artefact whose editor is open in split view; null shows normal Chat. */
  openArtefactId: string | null;
  openArtefact: (id: string, sessionId?: string | null) => void;
  /** Closes the artefact split view back to full-width Chat. */
  closeArtefact: () => void;
  homeRequest: number;
  homeError: WorkspaceHomeError | null;
  contextUsage: Record<string, unknown> | null;
  contextDetails: ContextUsageDetails | null;
  setContextDetails: (details: ContextUsageDetails | null) => void;
  transcriptActions: TranscriptActions | null;
  openHome: (mode?: WorkspaceMode) => void;
  /**
   * A prompt another page asked the next Chat landing composer to start with
   * (for example a scheduled-task template). Chat writes it into the landing
   * draft once and then calls `consumeHomeDraft`; any later New Chat clears it.
   */
  homeDraft: string | null;
  /** Opens a new Chat landing page with `text` already typed in its composer, ready to edit or send. */
  startChatWithDraft: (text: string) => void;
  /** Called by chat once `homeDraft` is in the composer, so it is not applied twice. */
  consumeHomeDraft: () => void;
  /** Switches mode without starting a new conversation, restoring that mode's last session. */
  switchMode: (mode: WorkspaceMode) => void;
  /** A route intent consumed by project-workspace, cleared once the session opens. */
  resumeSessionId: string | null;
  /** Folder selected for the Code landing draft; null means the default Code folder. */
  homeProject: Project | null;
  selectHomeProject: (project: Project | null) => void;
  enterProject: () => void;
  enterSession: (sessionId: string, modeHint?: WorkspaceMode, options?: { keepArtefact?: boolean }) => void;
  rememberSession: (sessionId: string) => void;
  toggleSessionPin: (sessionId: string) => void;
  setContextUsage: (usage: Record<string, unknown> | null) => void;
  setHomeError: (error: WorkspaceHomeError | null) => void;
  setTranscriptActions: (actions: TranscriptActions | null) => void;
};

/** The kinds of artefact the Artefacts page shows; `sheet`, `doc` and `whiteboard` can be created so far. */
export type ArtefactKind = 'doc' | 'slides' | 'sheet' | 'design' | 'design-system' | 'data' | 'whiteboard' | 'other';

/** One artefact as `GET /api/artefacts` lists it. Times are ISO strings. */
export type ArtefactSummary = {
  id: string;
  kind: ArtefactKind;
  title: string;
  /** The conversation Claude edits it in; null until the first request. */
  sessionId: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  openedAt: string;
};

/** A cell in a `claudeweb-sheet@1` file: a string starting with "=" is a formula. */
export type SheetCellValue = string | number | boolean | null;

/** Formatting for one cell of a `claudeweb-sheet@1` file. */
export type SheetCellStyle = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  bg?: string;
  align?: 'left' | 'center' | 'right';
  valign?: 'top' | 'middle' | 'bottom';
  fontSize?: number;
  /** Number format, such as "0.00", "#,##0", "0%" or "yyyy-mm-dd". */
  format?: string;
};

/** One worksheet of a `claudeweb-sheet@1` file; cells and styles are keyed by A1 address. */
export type SheetData = {
  name: string;
  cells: Record<string, SheetCellValue>;
  styles?: Record<string, SheetCellStyle>;
  /** Merged ranges such as "A1:C1". */
  merges?: string[];
  /** Pixels by column letter. */
  colWidths?: Record<string, number>;
  /** Pixels by row number. */
  rowHeights?: Record<string, number>;
  frozen?: { rows?: number; cols?: number };
};

/** A spreadsheet file as Claude and the editor both read and write it. */
export type SheetDocument = {
  format: 'claudeweb-sheet@1';
  sheets: SheetData[];
};

/**
 * A whiteboard file: an Excalidraw scene. `elements` may hold Excalidraw's
 * simplified "skeleton" elements written by Claude next to full ones.
 */
export type WhiteboardDocument = {
  type: 'excalidraw';
  version: number;
  source?: string;
  elements: Array<Record<string, unknown>>;
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
};

/** What an artefact's file holds: a spreadsheet, a whiteboard scene, or a document's Markdown. */
export type ArtefactContent = SheetDocument | WhiteboardDocument | string;

/** One artefact as its editor opens it; `content` is null when the file is missing or invalid. */
export type ArtefactDetail = ArtefactSummary & {
  content: ArtefactContent | null;
  contentError: string | null;
  /** Changes whenever the file does, whoever wrote it. */
  revision: string;
};

/** What the editor polls while it is open. */
export type ArtefactState = {
  revision: string;
  running: boolean;
  sessionId: string | null;
  lastError: string | null;
};

/** Real Agent SDK category snapshot, kept separate from billing input/output token counters. Optional lists depend on the running CLI version. */
export type ContextUsageDetails = {
  totalTokens: number;
  maxTokens: number;
  percentage: number;
  model?: string;
  categories: { name: string; tokens: number; color?: string; isDeferred?: boolean }[];
  memoryFiles?: { path: string; type: string; tokens: number }[];
  mcpTools?: { name: string; serverName: string; tokens: number; isLoaded?: boolean }[];
  systemTools?: { name: string; tokens: number }[];
};

/** The ordering applied to the project list, either alphabetically by name or by most recent activity, persisted alongside the user's appearance settings. */
export type ProjectSortOrder = 'name' | 'date';

/** Which list the sidebar search is currently showing: projects, conversations, research, running sessions or archived items. */
export type SidebarSearchMode = 'projects' | 'conversations' | 'research' | 'running' | 'archived';

/** A Project narrowed to the archived state so archived entries can be listed and restored without being mistaken for active projects. */
export type ArchivedProjectListItem = Project & { isArchived: true };

/** A ProjectSession whose LLM provider has been resolved into the required __provider field, so list rendering never has to re-derive it. */
export type SessionWithProvider = ProjectSession & {
  __provider: LLMProvider;
};

/** One archived session as returned by the archive API, carrying its own project identity because the owning project may itself be archived. */
export type ArchivedSessionListItem = {
  sessionId: string;
  provider: LLMProvider;
  projectId: string | null;
  projectPath: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isProjectArchived: boolean;
};

/** The subset of archived-session fields needed to render a recent-conversations row and reopen the session it points at. */
export type RecentConversationListItem = Pick<
  ArchivedSessionListItem,
  'sessionId' | 'provider' | 'projectId' | 'projectDisplayName' | 'sessionTitle' | 'lastActivity'
> & {
  createdAt?: string | null;
  isArchived?: boolean;
};

/** How the sidebar's Recents are narrowed and ordered on the server; see GET /api/providers/sessions/recent. */
export type RecentConversationsQuery = {
  /** `chat`: conversations in the Chat directory (`chatPath`); `project`: every other one. */
  scope?: 'chat' | 'project';
  chatPath?: string;
  status?: 'active' | 'archived' | 'all';
  sinceDays?: number | null;
  sort?: 'activity' | 'created' | 'name';
  order?: 'asc' | 'desc';
};

/**
 * The rename the sidebar currently has open, if any.
 *
 * One value rather than two id/draft pairs, so a project and a session cannot
 * both be mid-rename, and rows can be handed a resolved `isEditing` instead of
 * the raw id — a keystroke then only invalidates the row being renamed.
 *
 * A session rename carries the project that owns it so SidebarProjectList can
 * decide in O(1) which project row the draft belongs to. Without it every row
 * has to be handed the whole value and a keystroke invalidates all of them.
 */
export type ActiveSidebarRename =
  | { target: 'project'; id: string; draft: string }
  | { target: 'session'; id: string; projectId: string; draft: string };

/**
 * The sidebar's pending delete confirmation. One value rather than a pair of
 * nullable states, so a project dialog and a session dialog cannot both be
 * open — they are portalled at the same z-index and would stack. The project
 * variant carries the session count the dialog warns with, and the `sessions`
 * variant the ids of a bulk delete, resolved when the dialog was opened.
 */
export type PendingSidebarDeletion =
  | { kind: 'project'; project: Project; sessionCount: number }
  | { kind: 'session'; sessionId: string; sessionTitle: string; isArchived: boolean }
  | { kind: 'sessions'; sessionIds: string[] };

/**
 * The sessions ticked for a bulk action, scoped to the one project whose list
 * is in selection mode. Scoping it keeps a delete from mixing rows of two
 * projects, and lets every other project row be handed a constant `null`.
 */
export type SidebarSessionSelection = {
  projectId: string;
  sessionIds: ReadonlySet<string>;
};

/** Whether a TaskMaster MCP server is present and configured for a project, or null while that status is still unknown. */
export type MCPServerStatus = {
  hasMCPServer?: boolean;
  isConfigured?: boolean;
} | null;

// Retained as `name` for backwards compatibility with existing settings
// consumers; the value is populated from `projectId` by normalizeProjectForSettings.
export type SettingsProject = {
  name: string;
  displayName: string;
  fullPath: string;
  path?: string;
};

// ---------------------------

//----------------- ASSISTANT RESPONSE PRESENTATION ------------

/** One user turn and its assistant response; process rows fold together while the trailing answer remains visible. */
export type AssistantResponseTurn = {
  key: string;
  user?: ChatMessage;
  messages: ChatMessage[];
  process: ChatMessage[];
  answer: ChatMessage[];
  copyContent: string;
  model?: string;
};

//----------------- SIDEBAR SEARCH ------------

/** Identifies one search hit while history loads; its owning session prevents stale jumps after navigation. */
export type MessageSearchTarget = {
  query?: string;
  snippet?: string;
  timestamp?: string;
  messageUuid?: string;
  role?: string;
  sessionId?: string;
};

/** Full result set of a conversation search, combining per-project message matches, session-title matches, the total match count and the query that produced them. */
export type ConversationSearchResults = {
  results: ConversationProjectResult[];
  titleResults: SessionTitleSearchResult[];
  totalMatches: number;
  query: string;
};

/** Progress of an in-flight conversation search, reported as the number of projects scanned out of the total so the UI can show how far the scan has got. */
export type SearchProgress = {
  scannedProjects: number;
  totalProjects: number;
};

/** One session whose title matched a conversation search, carrying enough project and session identity to open that session directly. */
export type SessionTitleSearchResult = {
  sessionId: string;
  provider: string;
  projectId: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  lastActivity: string | null;
};

/** All conversation matches found inside a single project during a search, grouped so the results can be rendered under one project heading. */
export type ConversationProjectResult = {
  // Emitted by the provider search service so the sidebar can map a
  // match back to the Project in its current state by projectId.
  projectId: string | null;
  projectName: string;
  projectDisplayName: string;
  sessions: ConversationSession[];
};

/** One session within a ConversationProjectResult, pairing the session's summary with the individual message matches found in it. */
type ConversationSession = {
  sessionId: string;
  sessionSummary: string;
  provider?: string;
  matches: ConversationMatch[];
};

/** A single matching message from a conversation search, holding the author role, the surrounding snippet and the ranges to highlight inside that snippet. */
type ConversationMatch = {
  role: string;
  snippet: string;
  highlights: SnippetHighlight[];
  timestamp: string | null;
  provider?: string;
  messageUuid?: string | null;
};

/** A start/end character range within a search-result snippet that should be visually marked as the matched text. */
type SnippetHighlight = {
  start: number;
  end: number;
};

// ---------------------------

//----------------- PROVIDER SKILLS ------------

/** The LLM provider whose skills are being listed, uploaded or deleted; use it to target the provider-specific skills endpoints. */
export type SkillsProvider = LLMProvider;

/** Where a skill was discovered - the user's home directory, a project, a plugin, the repository, an admin location, or the built-in system set - used to group, order and label skills and to decide whether one can be deleted. */
export type SkillsScope = 'user' | 'project' | 'plugin' | 'repo' | 'admin' | 'system';

/** A project workspace whose skills can be listed or added to, identified by `projectId` with optional display name and path; passed into the skills settings UI as the list of selectable project scopes. */
export type SkillsProject = {
  projectId: string;
  displayName?: string;
  fullPath?: string;
  path?: string;
};

/** One skill available to a provider, carrying its slash command, description, originating scope and source path plus the owning plugin or project when it came from one. */
export type ProviderSkill = {
  provider: SkillsProvider;
  name: string;
  description: string;
  command: string;
  scope: SkillsScope;
  sourcePath: string;
  /** Disabled entries remain manageable but are excluded from runtime discovery. */
  enabled?: boolean;
  pluginName?: string;
  pluginId?: string;
  projectDisplayName?: string;
  projectPath?: string;
};

/** One skill to upload, holding its SKILL.md content, the directory and file names to write it under, and any accompanying base64-encoded support files. */
export type ProviderSkillCreateEntryPayload = {
  content: string;
  directoryName?: string;
  fileName?: string;
  files?: Array<{
    relativePath: string;
    content: string;
    encoding: 'base64';
  }>;
};

// ---------------------------

//----------------- TASK MASTER ------------

/** Identifier of a TaskMaster task or subtask, which TaskMaster may emit as either a number or a string. */
export type TaskId = string | number;

/** One task as returned by TaskMaster, including its status, priority, dependencies, implementation details and nested subtasks. */
export type TaskMasterTask = {
  id: TaskId;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  details?: string;
  testStrategy?: string;
  parentId?: TaskId;
  dependencies?: TaskId[];
  subtasks?: TaskMasterTask[];
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
};

/** A minimal pointer to a task, used by callbacks that only need its id and title rather than the full task record. */
export type TaskReference = {
  id: TaskId;
  title?: string;
  [key: string]: unknown;
};

/** A task handed to a click handler, which may be either a complete TaskMasterTask or a lightweight TaskReference. */
export type TaskSelection = TaskMasterTask | TaskReference;

/** A product-requirements document in a project's TaskMaster directory, used both for listing PRDs and for editing their content. */
export type PrdFile = {
  name: string;
  content?: string;
  isExisting?: boolean;
  modified?: string;
  created?: string;
  path?: string;
  size?: number;
  [key: string]: unknown;
};

/** The TaskMaster section of a project record, describing whether the project has been initialised and the status metadata TaskMaster reports for it. */
export type TaskMasterProjectInfo = {
  hasTaskmaster?: boolean;
  status?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

/** A Project augmented with the flattened TaskMaster fields (configured flag, status and task counts) that the task board and its callers read directly. */
export type TaskMasterProject = Project & {
  taskMasterConfigured?: boolean;
  taskMasterStatus?: string;
  taskCount?: number;
  completedCount?: number;
  taskmaster?: TaskMasterProjectInfo;
};




/** The layout the task board is currently rendering: kanban columns, a flat list, or a grid. */
export type TaskBoardView = 'kanban' | 'list' | 'grid';

/** The task field the board is currently sorted by. */
export type TaskBoardSortField = 'id' | 'title' | 'status' | 'priority' | 'updated';

/** The direction of the task board's current sort, ascending or descending. */
export type TaskBoardSortOrder = 'asc' | 'desc';

/** One column of the kanban board, pairing its status and display colours with the tasks that belong to it. */
export type TaskKanbanColumn = {
  id: string;
  title: string;
  status: string;
  color: string;
  headerColor: string;
  tasks: TaskMasterTask[];
};

/** A TaskMaster task's lifecycle state; the known values are enumerated and the string fallback tolerates statuses added by newer TaskMaster releases. */
type TaskStatus =
  | 'pending'
  | 'in-progress'
  | 'done'
  | 'review'
  | 'blocked'
  | 'deferred'
  | 'cancelled'
  | string;

/** A TaskMaster task's priority; high, medium and low are the known values and the string fallback tolerates anything else TaskMaster emits. */
type TaskPriority = 'high' | 'medium' | 'low' | string;

//----------------- TRANSCRIPT APPEARANCE ------------

/** User-selected reading sizes applied to chat prose without resizing the surrounding interface. */
export type TranscriptAppearance = {
  textSize: 'small' | 'medium' | 'large';
  /** Independent side-chat text size; auto is one step smaller than main chat. */
  sideChatTextSize: 'auto' | 'small' | 'medium' | 'large';
  lineSpacing: 'compact' | 'standard' | 'relaxed';
  width: 'narrow' | 'standard' | 'wide';
};

// ---------------------------

// ---------------------------
// Scheduled tasks (ClaudeWeb)
// ---------------------------

/** When a scheduled task runs; times of day are read in the task's time zone. 0 = Sunday. */
export type ScheduledTaskSchedule =
  | { kind: 'once'; at: string }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'interval'; hours: number };

/**
 * How much an unattended scheduled run may do without asking. Nobody can approve
 * anything during a scheduled run, so requests that would wait are refused.
 * manual: nothing is approved automatically; only tools on the allow list run.
 * edits (shown as "Auto"): file edits are approved automatically; other requests need the allow list.
 * all: every tool runs without asking.
 */
export type ScheduledTaskPermission = 'manual' | 'edits' | 'all';

export type ScheduledTaskRun = {
  id: string;
  sessionId: string | null;
  source: 'schedule' | 'manual';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};

/** One task as `GET /api/scheduled-tasks` returns it, newest runs first. */
export type ScheduledTask = {
  id: string;
  name: string;
  projectPath: string;
  prompt: string;
  schedule: ScheduledTaskSchedule | null;
  timezone: string;
  model: string | null;
  permission: ScheduledTaskPermission;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  runs: ScheduledTaskRun[];
};

/** What the editor sends to create or update a task. */
export type ScheduledTaskInput = {
  name: string;
  projectPath: string;
  prompt: string;
  schedule: ScheduledTaskSchedule;
  timezone: string;
  model: string | null;
  permission: ScheduledTaskPermission;
  /** The Claude allow/block lists to run with; left out, the saved ones are kept. */
  toolsSettings?: { allowedTools: string[]; disallowedTools: string[] };
  enabled: boolean;
};
//----------------- CODE HOME USAGE DASHBOARD ------------
/** History periods accepted by the local Claude Usage dashboard endpoint. */
export type UsageDashboardRange = 'all' | '30' | '7';
/** Billing token categories, kept separate so cache traffic is never mistaken for fresh input. */
export type UsageDashboardTokens = { input: number; output: number; cacheRead: number; cacheCreate: number };
/** One model's token totals in a history period or a daily bucket. */
export type UsageDashboardModel = { model: string; tokens: UsageDashboardTokens; total: number };
/** Calendar-day history in the viewer's requested time zone, including zero-activity days. */
export type UsageDashboardDay = { date: string; tokens: UsageDashboardTokens; total: number; messages: number; models: UsageDashboardModel[] };
/** Local Code-session history returned by the bundled Claude Usage plugin, independent of live quota authentication. */
export type UsageDashboardData = {
  range: UsageDashboardRange; timeZone: string; start: string; end: string;
  summary: { sessions: number; messages: number; tokens: UsageDashboardTokens; total: number;
    activeDays: number; peakHour: number | null; topModel: string | null };
  daily: UsageDashboardDay[]; byModel: UsageDashboardModel[];
};
// ---------------------------
//----------------- CHAT UPLOADS AND PROJECT FILE MANAGEMENT ------------

/** Bytes confirmed by the upload server across all attachments in one composer submission. */
export type AttachmentUploadProgress = {
  loaded: number;
  total: number;
  /** Position and confirmed bytes of the current file, for the attachment card's percentage. */
  fileIndex?: number;
  fileLoaded?: number;
  fileTotal?: number;
};

/** Persisted attachment metadata shown by the project file page and its file-type formatter. */
export type ProjectUploadedFile = {
  storedName: string;
  name: string;
  path: string;
  size: number;
  mimeType: string | null;
  sessionId: string | null;
  uploadedAt: string;
  /** False if the physical file has been removed outside ClaudeWeb. */
  exists: boolean;
};

// ---------------------------

//----------------- QUOTED TEXT AND SIDE CHATS ------------

/** Immutable visible-text selection, retained even if its source later changes. */
export type TextQuote = {
  id: string;
  messageKey: string;
  text: string;
  role: string;
  kind: 'text' | 'thinking';
  startOffset: number;
  timestamp: string;
};

/** A separate text-only conversation; it never becomes a main transcript session. */
export type SideChat = {
  id: string;
  parentSessionId: string;
  projectId: string;
  source: TextQuote;
  model: string;
  effort: string;
  createdAt: string;
  minimized: boolean;
  position: { x: number; y: number; width: number; height: number };
  draft: string;
  status: 'idle' | 'running' | 'error';
  error?: string;
  messages: Array<{ id: string; role: 'user' | 'assistant'; content: string }>;
};

// ---------------------------

//----------------- PROJECT MEMORIES ------------

/** A managed CLAUDE.md instruction; optional provenance survives edits but is excluded from model instructions. */
export type ProjectMemoryEntry = {
  id: string; text: string; createdAt: string; updatedAt: string;
  source?: TextQuote; sourceSessionId?: string;
};

/** A current project-file snapshot; version is required for conflict-safe writes across devices. */
export type ProjectMemorySnapshot = {
  projectId: string; path: string; version: string; entries: ProjectMemoryEntry[];
};
//----------------- SETTINGS EXTENSION REFRESH ------------
/** Registers one mounted extension list's refresh action with Settings; null removes it on unmount. */
export type SettingsExtensionRefreshRegistration = (refresh: (() => Promise<void>) | null) => void;

//----------------- VOICE INPUT ------------
/** Supported voice-to-text upstream protocols. */
export type VoiceProtocolMode = 'openai-rest' | 'openai-realtime';

/** Server-stored voice-to-text configuration returned without raw API keys. */
export type VoiceConfig = {
  enabled: boolean;
  mode: VoiceProtocolMode;
  baseUrl: string;
  model: string;
  language: string;
  vadSilenceMs: number;
  hasApiKey: boolean;
  apiKeyPreview: string;
  configured: boolean;
};

/** Partial update or test payload for voice-to-text settings. */
export type VoiceConfigUpdatePayload = {
  enabled?: boolean;
  mode?: VoiceProtocolMode;
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string;
  language?: string;
  vadSilenceMs?: number;
};

//----------------- BUILT-IN BROWSER ------------

/** Browser engine the server can use for its graphical browser panel. */
export type BuiltinBrowser = 'firefox' | 'chromium';

/** Saved engine and executable availability reported by the server for Settings. */
export type BuiltinBrowserSettings = { selected: BuiltinBrowser; installed: Record<BuiltinBrowser, boolean> };

// ---------------------------

// ----------------- RESEARCH -----------------
/** Admission metadata carried by one chat send. Only the first template turn can seed a plan. */
export type ResearchStepRequest = {
  scope?: string[];
  revision: number;
  stepId: string;
  mode: 'continuous' | 'single';
  zh: boolean;
  seed?: {
    templateId: string;
    title: string;
    steps: ResearchPlanStep[];
    settings: { background: boolean };
  };
};

/** Versioned research workspace contracts. */
export type {
  ResearchPlan,
  ResearchArtifact,
  ResearchPlanHistoryAction,
  ResearchPlanHistoryEntry,
  ResearchPlanOutputFormat,
  ResearchPlanRunMode,
  ResearchPlanSettings,
  ResearchPlanStep,
  ResearchPlanStepStatus,
  ResearchProject,
  ResearchRevision,
  ResearchSource,
  ResearchSummary,
} from 'shared/research.js';
