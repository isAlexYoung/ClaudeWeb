/**
 * Two seams between the chat runtime and the plugins module, kept in shared code
 * so neither module imports the other:
 *
 * - Agent extensions: when the Claude runtime assembles a query it asks for the
 *   native Claude Code plugins, live hooks, host-proxied MCP tools and system
 *   prompt additions that enabled ClaudeWeb plugins contribute.
 * - Plugin commands: the slash-command menu lists the `commands/` folders of
 *   those native plugins.
 * - Run activity: the run registry reports every event of every run, and the
 *   sessions service reports sessions being created, renamed and removed, so
 *   plugins can follow conversations without reaching into either.
 */
import type { NormalizedMessage } from '@/shared/types.js';

export type AgentHookCallback = (
  input: Record<string, unknown>,
  toolUseId: string | undefined,
  options: { signal?: AbortSignal },
) => Promise<Record<string, unknown>>;

/** Shaped like the Agent SDK's HookCallbackMatcher; `timeout` is in seconds. */
export type AgentHookMatcher = { matcher?: string; hooks: AgentHookCallback[]; timeout?: number };

export type AgentExtensions = {
  /** `Options.plugins` entries: native Claude Code plugin directories. */
  plugins: Array<{ type: 'local'; path: string }>;
  hooks: Record<string, AgentHookMatcher[]>;
  /** In-process MCP servers (`createSdkMcpServer` results), keyed by server name. */
  mcpServers: Record<string, unknown>;
  systemPromptAppend: string;
};

export type AgentExtensionContext = {
  /** The app session the query runs for, when there is one. */
  sessionId: string | null;
  cwd: string | null;
};

type AgentExtensionSource = (context: AgentExtensionContext) => Promise<AgentExtensions> | AgentExtensions;

let extensionSource: AgentExtensionSource | null = null;

export function emptyAgentExtensions(): AgentExtensions {
  return { plugins: [], hooks: {}, mcpServers: {}, systemPromptAppend: '' };
}

/** Registered once by the plugins module; `null` removes it (tests). */
export function setAgentExtensionSource(source: AgentExtensionSource | null): void {
  extensionSource = source;
}

/** What plugins add to one query. A failing source adds nothing rather than failing the turn. */
export async function collectAgentExtensions(context: AgentExtensionContext): Promise<AgentExtensions> {
  if (!extensionSource) return emptyAgentExtensions();
  try {
    return await extensionSource(context);
  } catch (error) {
    console.warn('[Plugins] Could not collect agent extensions:', error instanceof Error ? error.message : error);
    return emptyAgentExtensions();
  }
}

/**
 * Adds plugin extensions to SDK options the runtime has already built. The
 * host's own hooks stay first; plugin MCP servers are left out when the turn
 * runs with MCP turned off.
 */
export function applyAgentExtensions(
  sdkOptions: Record<string, any>,
  extensions: AgentExtensions,
  options: { mcpAllowed: boolean },
): void {
  if (extensions.plugins.length > 0) {
    sdkOptions.plugins = [...(Array.isArray(sdkOptions.plugins) ? sdkOptions.plugins : []), ...extensions.plugins];
  }
  for (const [event, matchers] of Object.entries(extensions.hooks)) {
    if (matchers.length === 0) continue;
    sdkOptions.hooks = sdkOptions.hooks ?? {};
    sdkOptions.hooks[event] = [...(sdkOptions.hooks[event] ?? []), ...matchers];
  }
  if (options.mcpAllowed && Object.keys(extensions.mcpServers).length > 0) {
    sdkOptions.mcpServers = { ...(sdkOptions.mcpServers ?? {}), ...extensions.mcpServers };
  }
  const append = extensions.systemPromptAppend.trim();
  if (append && sdkOptions.systemPrompt && typeof sdkOptions.systemPrompt === 'object') {
    const current = typeof sdkOptions.systemPrompt.append === 'string' ? sdkOptions.systemPrompt.append : '';
    sdkOptions.systemPrompt.append = current ? `${current}\n\n${append}` : append;
  }
}

/** A `commands/` folder of a native Claude Code plugin shipped by a ClaudeWeb plugin. */
export type PluginCommandDirectory = {
  directory: string;
  /** Claude Code's namespace for the plugin's commands: `/<prefix>:<command>`. */
  prefix: string;
  pluginName: string;
};

/** The project the command list is for; plugins scoped to other projects are left out. */
export type PluginCommandContext = { cwd: string | null };

let commandDirectorySource: ((context: PluginCommandContext) => PluginCommandDirectory[]) | null = null;

/** Registered by the plugins module so the slash-command menu can list plugin commands. */
export function setPluginCommandDirectorySource(source: ((context: PluginCommandContext) => PluginCommandDirectory[]) | null): void {
  commandDirectorySource = source;
}

export function listPluginCommandDirectories(context: PluginCommandContext = { cwd: null }): PluginCommandDirectory[] {
  if (!commandDirectorySource) return [];
  try {
    return commandDirectorySource(context);
  } catch (error) {
    console.warn('[Plugins] Could not list plugin commands:', error instanceof Error ? error.message : error);
    return [];
  }
}

export type RunActivity =
  | { type: 'run_started'; sessionId: string; provider: string }
  /** Every event a run emits, after the registry gave it the app session id (and a `seq`, except stream deltas). */
  | { type: 'run_event'; event: NormalizedMessage }
  | {
    type: 'session';
    action: 'created' | 'renamed' | 'deleted' | 'archived';
    sessionId: string;
    title?: string | null;
    projectPath?: string | null;
  };

type RunActivityListener = (activity: RunActivity) => void;

const activityListeners = new Set<RunActivityListener>();

export function onRunActivity(listener: RunActivityListener): () => void {
  activityListeners.add(listener);
  return () => { activityListeners.delete(listener); };
}

/** Never throws: a listener's failure must not reach the run that reported the event. */
export function reportRunActivity(activity: RunActivity): void {
  for (const listener of activityListeners) {
    try {
      listener(activity);
    } catch (error) {
      console.warn('[Plugins] Run activity listener failed:', error instanceof Error ? error.message : error);
    }
  }
}
