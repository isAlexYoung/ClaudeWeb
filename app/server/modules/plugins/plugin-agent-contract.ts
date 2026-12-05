/**
 * Agent-side contributions (plugin API v3): what a ClaudeWeb plugin adds to Claude
 * Code itself. Each one goes through a native Claude Code mechanism rather than a
 * ClaudeWeb-only API:
 *
 * - `claudePlugin`: a native Claude Code plugin folder shipped inside the plugin
 *   (its own `.claude-plugin/plugin.json` with commands, skills, agents, hooks and
 *   MCP servers), loaded with the Agent SDK's `plugins: [{ type: 'local' }]`.
 *   `scope: "projects"` makes all of the plugin's agent contributions wait until
 *   the user turns them on for a project (Details > Contributions > Claude).
 * - `agentHooks`: Agent SDK hooks the host registers on every chat turn and
 *   forwards to the plugin backend (`POST /claude-hooks/<Event>`).
 * - `contributes.tools`: MCP tools the host serves in-process and forwards to the
 *   plugin backend (`POST /claude-tools/<name>`).
 * - `contributes.systemPromptAppend`: text added to the system prompt of every turn.
 *
 * Keep in sync with packages/plugin-sdk/contract.cjs.
 */
import path from 'node:path';

/** Hook events a plugin may handle. `matcher` applies to the tool events only. */
export const AGENT_HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'UserPromptSubmit',
  'SessionStart',
  'Stop',
  'SubagentStop',
  'PreCompact',
  'Notification',
] as const;
export type AgentHookEvent = (typeof AGENT_HOOK_EVENTS)[number];

/** Events whose `onError: "deny"` has an effect: a failed hook blocks the tool call or the prompt. */
export const DENYABLE_HOOK_EVENTS: readonly AgentHookEvent[] = ['PreToolUse', 'UserPromptSubmit'];

export const HOOK_TIMEOUT_MIN_MS = 100;
export const HOOK_TIMEOUT_MAX_MS = 30_000;
export const HOOK_TIMEOUT_DEFAULT_MS = 5_000;
export const MAX_AGENT_HOOKS = 16;
export const MAX_AGENT_TOOLS = 32;
export const MAX_SYSTEM_PROMPT_APPEND_BYTES = 4096;
const MAX_TOOL_SCHEMA_BYTES = 16 * 1024;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export type PluginAgentHook = {
  event: AgentHookEvent;
  matcher: string | null;
  timeoutMs: number;
  onError: 'allow' | 'deny';
};

export type PluginAgentTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

/**
 * Where a plugin's agent contributions apply: in every project, or only in the
 * projects the user picks. Declared by `claudePlugin.scope`; the user can change it.
 */
export const AGENT_SCOPES = ['global', 'projects'] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export type PluginAgentContributions = {
  /** Folder of the native Claude Code plugin, relative to the plugin root. */
  claudePlugin: { path: string; scope: AgentScope } | null;
  hooks: PluginAgentHook[];
  tools: PluginAgentTool[];
  systemPromptAppend: string;
};

export function emptyAgentContributions(): PluginAgentContributions {
  return { claudePlugin: null, hooks: [], tools: [], systemPromptAppend: '' };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A relative folder inside the plugin; `.` is the plugin root itself. */
function normalizeFolder(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!trimmed) return null;
  if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) return null;
  const segments = trimmed.split('/');
  if (segments.some((segment) => segment === '..' || segment === '')) return null;
  return segments.filter((segment) => segment !== '.').join('/') || '.';
}

function contributesOf(manifest: Record<string, unknown>): Record<string, unknown> {
  return isPlainObject(manifest.contributes) ? manifest.contributes : {};
}

/** Whether the manifest declares anything for the agent side. Such plugins need no entry module. */
export function hasDeclaredAgentContributions(manifest: Record<string, unknown>): boolean {
  const contributes = contributesOf(manifest);
  return (manifest.claudePlugin !== undefined && manifest.claudePlugin !== null)
    || (Array.isArray(manifest.agentHooks) && manifest.agentHooks.length > 0)
    || (Array.isArray(contributes.tools) && contributes.tools.length > 0)
    || (typeof contributes.systemPromptAppend === 'string' && contributes.systemPromptAppend.trim().length > 0);
}

/** Permissions each agent contribution needs; a manifest has to declare them. */
export function requiredAgentPermissions(agent: PluginAgentContributions): string[] {
  const required = new Set<string>();
  if (agent.claudePlugin || agent.systemPromptAppend) required.add('claude:plugin');
  if (agent.hooks.length > 0) required.add('agent:hooks');
  if (agent.tools.length > 0) required.add('agent:tools');
  return [...required];
}

type Result<T> = { valid: true; value: T } | { valid: false; error: string };

function validateClaudePlugin(raw: unknown): Result<{ path: string; scope: AgentScope } | null> {
  if (raw === undefined || raw === null) return { valid: true, value: null };
  const folder = normalizeFolder(isPlainObject(raw) ? raw.path : raw);
  if (!folder) {
    return { valid: false, error: 'claudePlugin must be a relative folder (or { "path": "<folder>" }) inside the plugin' };
  }
  const scope = isPlainObject(raw) && raw.scope !== undefined ? raw.scope : 'global';
  if (typeof scope !== 'string' || !(AGENT_SCOPES as readonly string[]).includes(scope)) {
    return { valid: false, error: `claudePlugin.scope must be one of: ${AGENT_SCOPES.join(', ')}` };
  }
  return { valid: true, value: { path: folder, scope: scope as AgentScope } };
}

/** Whether `cwd` is one of `projects` or inside one. Paths compare resolved; case-insensitively on Windows. */
export function isInsideProjects(cwd: string | null | undefined, projects: readonly string[]): boolean {
  if (!cwd || projects.length === 0) return false;
  const fold = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const target = fold(path.resolve(cwd));
  return projects.some((project) => {
    const base = fold(path.resolve(project));
    const relative = path.relative(base, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
}

function validateHooks(raw: unknown): Result<PluginAgentHook[]> {
  if (raw === undefined || raw === null) return { valid: true, value: [] };
  if (!Array.isArray(raw)) return { valid: false, error: 'agentHooks must be an array' };
  if (raw.length > MAX_AGENT_HOOKS) return { valid: false, error: `agentHooks may list at most ${MAX_AGENT_HOOKS} hooks` };
  const hooks: PluginAgentHook[] = [];
  for (const [index, entry] of raw.entries()) {
    const label = `agentHooks[${index}]`;
    if (!isPlainObject(entry)) return { valid: false, error: `${label} must be an object` };
    if (typeof entry.event !== 'string' || !(AGENT_HOOK_EVENTS as readonly string[]).includes(entry.event)) {
      return { valid: false, error: `${label}.event must be one of: ${AGENT_HOOK_EVENTS.join(', ')}` };
    }
    let matcher: string | null = null;
    if (entry.matcher !== undefined && entry.matcher !== null) {
      if (typeof entry.matcher !== 'string' || !entry.matcher.trim() || entry.matcher.length > 200) {
        return { valid: false, error: `${label}.matcher must be a non-empty string of at most 200 characters` };
      }
      matcher = entry.matcher.trim();
    }
    let timeoutMs = HOOK_TIMEOUT_DEFAULT_MS;
    if (entry.timeoutMs !== undefined) {
      if (
        typeof entry.timeoutMs !== 'number' || !Number.isInteger(entry.timeoutMs)
        || entry.timeoutMs < HOOK_TIMEOUT_MIN_MS || entry.timeoutMs > HOOK_TIMEOUT_MAX_MS
      ) {
        return { valid: false, error: `${label}.timeoutMs must be an integer from ${HOOK_TIMEOUT_MIN_MS} to ${HOOK_TIMEOUT_MAX_MS}` };
      }
      timeoutMs = entry.timeoutMs;
    }
    if (entry.onError !== undefined && entry.onError !== 'allow' && entry.onError !== 'deny') {
      return { valid: false, error: `${label}.onError must be "allow" or "deny"` };
    }
    hooks.push({ event: entry.event as AgentHookEvent, matcher, timeoutMs, onError: entry.onError === 'deny' ? 'deny' : 'allow' });
  }
  return { valid: true, value: hooks };
}

function validateTools(raw: unknown): Result<PluginAgentTool[]> {
  if (raw === undefined || raw === null) return { valid: true, value: [] };
  if (!Array.isArray(raw)) return { valid: false, error: 'contributes.tools must be an array' };
  if (raw.length > MAX_AGENT_TOOLS) return { valid: false, error: `contributes.tools may list at most ${MAX_AGENT_TOOLS} tools` };
  const tools: PluginAgentTool[] = [];
  const names = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const label = `contributes.tools[${index}]`;
    if (!isPlainObject(entry)) return { valid: false, error: `${label} must be an object` };
    if (typeof entry.name !== 'string' || !TOOL_NAME.test(entry.name)) {
      return { valid: false, error: `${label}.name must be 1-64 letters, digits, "_" or "-"` };
    }
    if (names.has(entry.name)) return { valid: false, error: `${label}.name "${entry.name}" is declared twice` };
    names.add(entry.name);
    if (typeof entry.description !== 'string' || !entry.description.trim() || entry.description.length > 1024) {
      return { valid: false, error: `${label}.description must be a non-empty string of at most 1024 characters` };
    }
    const inputSchema = entry.inputSchema === undefined ? { type: 'object', properties: {} } : entry.inputSchema;
    if (!isPlainObject(inputSchema) || inputSchema.type !== 'object') {
      return { valid: false, error: `${label}.inputSchema must be a JSON Schema with "type": "object"` };
    }
    if (inputSchema.properties !== undefined && !isPlainObject(inputSchema.properties)) {
      return { valid: false, error: `${label}.inputSchema.properties must be an object` };
    }
    let size = 0;
    try { size = Buffer.byteLength(JSON.stringify(inputSchema), 'utf8'); } catch { size = Infinity; }
    if (size > MAX_TOOL_SCHEMA_BYTES) {
      return { valid: false, error: `${label}.inputSchema must be at most ${MAX_TOOL_SCHEMA_BYTES} bytes of JSON` };
    }
    tools.push({ name: entry.name, description: entry.description.trim(), inputSchema });
  }
  return { valid: true, value: tools };
}

function validateSystemPromptAppend(raw: unknown): Result<string> {
  if (raw === undefined || raw === null) return { valid: true, value: '' };
  if (typeof raw !== 'string') return { valid: false, error: 'contributes.systemPromptAppend must be a string' };
  const text = raw.trim();
  if (Buffer.byteLength(text, 'utf8') > MAX_SYSTEM_PROMPT_APPEND_BYTES) {
    return { valid: false, error: `contributes.systemPromptAppend must be at most ${MAX_SYSTEM_PROMPT_APPEND_BYTES} bytes` };
  }
  return { valid: true, value: text };
}

/**
 * Validates `claudePlugin`, `agentHooks`, `contributes.tools` and
 * `contributes.systemPromptAppend`. Each contribution must come with the
 * permission that unlocks it in `permissions`, and hooks and tools need a
 * `server` entry to forward to.
 */
export function validateAndNormalizeAgentContributions(
  manifest: Record<string, unknown>,
): { valid: true; agent: PluginAgentContributions } | { valid: false; error: string } {
  const claudePlugin = validateClaudePlugin(manifest.claudePlugin);
  if (!claudePlugin.valid) return claudePlugin;
  const hooks = validateHooks(manifest.agentHooks);
  if (!hooks.valid) return hooks;
  const contributes = contributesOf(manifest);
  const tools = validateTools(contributes.tools);
  if (!tools.valid) return tools;
  const systemPromptAppend = validateSystemPromptAppend(contributes.systemPromptAppend);
  if (!systemPromptAppend.valid) return systemPromptAppend;

  const agent: PluginAgentContributions = {
    claudePlugin: claudePlugin.value,
    hooks: hooks.value,
    tools: tools.value,
    systemPromptAppend: systemPromptAppend.value,
  };

  const declared = new Set(Array.isArray(manifest.permissions) ? manifest.permissions.filter((p) => typeof p === 'string') : []);
  for (const permission of requiredAgentPermissions(agent)) {
    if (!declared.has(permission)) {
      return { valid: false, error: `${describeNeed(permission)} needs "${permission}" in permissions` };
    }
  }
  const hasServer = typeof manifest.server === 'string' && manifest.server.trim().length > 0;
  if ((agent.hooks.length > 0 || agent.tools.length > 0) && !hasServer) {
    return { valid: false, error: 'agentHooks and contributes.tools need a server entry to forward to' };
  }
  return { valid: true, agent };
}

function describeNeed(permission: string): string {
  if (permission === 'agent:hooks') return 'agentHooks';
  if (permission === 'agent:tools') return 'contributes.tools';
  return 'claudePlugin / contributes.systemPromptAppend';
}
