import fs from 'node:fs';
import path from 'node:path';

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import {
  emptyAgentExtensions,
  type AgentExtensionContext,
  type AgentExtensions,
  type AgentHookCallback,
  type PluginCommandDirectory,
} from '@/shared/agent-extensions.js';

import {
  DENYABLE_HOOK_EVENTS,
  isInsideProjects,
  type AgentScope,
  type PluginAgentContributions,
  type PluginAgentHook,
  type PluginAgentTool,
} from './plugin-agent-contract.js';
import type { PluginLogService } from './plugin-logs.service.js';

/** How long a tool call may take in the plugin backend before Claude gets an error back. */
const TOOL_CALL_TIMEOUT_MS = 120_000;
/** Largest response the host reads back from a hook or tool call. */
const MAX_RESPONSE_BYTES = 1024 * 1024;
/** Keys a hook response may set; anything else the backend returns is dropped. */
const HOOK_OUTPUT_KEYS = ['continue', 'suppressOutput', 'stopReason', 'decision', 'systemMessage', 'reason', 'hookSpecificOutput'];

export type BridgePlugin = {
  name: string;
  version?: string;
  enabled?: boolean;
  compatible?: boolean;
  grantedPermissions?: string[];
  agent?: PluginAgentContributions;
  /** False when the user left this plugin's system prompt text out (Details > Contributions). */
  systemPromptEnabled?: boolean;
  /** `projects`: its agent contributions load only in `agentProjects` (and folders inside them). */
  agentScope?: AgentScope;
  agentProjects?: string[];
};

type BridgeDependencies = {
  listPlugins(): BridgePlugin[];
  getPluginDirectory(pluginName: string): string | null;
  /** Starts the plugin backend when needed; returns its port and the user's secrets for it. */
  prepareRpc(pluginName: string): Promise<{ port: number; secrets: Record<string, unknown> }>;
  logs: PluginLogService;
  fetch?: typeof fetch;
};

function errorText(error: unknown): string {
  if (error instanceof Error) return error.name === 'AbortError' ? 'timed out' : error.message;
  return String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** What a failed hook returns when its manifest says `onError: "deny"`. */
export function deniedHookOutput(event: string, reason: string): Record<string, unknown> {
  if (event === 'PreToolUse') {
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
  }
  if (event === 'UserPromptSubmit') return { decision: 'block', reason };
  return {};
}

/** Keeps the documented hook output fields and pins `hookSpecificOutput` to the event that ran. */
export function sanitizeHookOutput(event: string, value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) return {};
  const output: Record<string, unknown> = {};
  for (const key of HOOK_OUTPUT_KEYS) {
    if (value[key] !== undefined) output[key] = value[key];
  }
  if (output.hookSpecificOutput !== undefined) {
    output.hookSpecificOutput = isPlainObject(output.hookSpecificOutput)
      ? { ...output.hookSpecificOutput, hookEventName: event }
      : undefined;
    if (output.hookSpecificOutput === undefined) delete output.hookSpecificOutput;
  }
  return output;
}

/** MCP `CallToolResult`, as the SDK's `tool()` handler returns it. */
type CallToolResult = Awaited<ReturnType<Parameters<typeof tool>[3]>>;

/** Accepts an MCP `CallToolResult`, a string, or any JSON value (sent to Claude as JSON text). */
export function toCallToolResult(value: unknown): CallToolResult {
  if (isPlainObject(value) && Array.isArray(value.content)) {
    // Content blocks are passed through as the backend sent them; the MCP client validates them.
    const content = value.content.filter(isPlainObject) as CallToolResult['content'];
    return { content, ...(value.isError === true ? { isError: true } : {}) };
  }
  if (typeof value === 'string') return { content: [{ type: 'text', text: value }] };
  return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] };
}

/** zod shape for the SDK's `tool()`; falls back to accepting any input when the schema cannot be converted. */
export function zodShapeOf(schema: Record<string, unknown>): Record<string, z.ZodType> {
  try {
    const converted = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    if (converted instanceof z.ZodObject) return converted.shape as Record<string, z.ZodType>;
  } catch { /* fall through */ }
  return { input: z.unknown().optional() };
}

/**
 * Turns the agent contributions of enabled plugins into Agent SDK options for one
 * query: native Claude Code plugin folders, hook callbacks and an in-process MCP
 * server per plugin, each gated on the permission the user granted. Hooks and
 * tools are forwarded to the plugin backend over loopback HTTP with the same
 * `x-plugin-secret-*` headers as browser RPC.
 */
export function createPluginAgentBridge(dependencies: BridgeDependencies) {
  const fetchImpl = dependencies.fetch ?? fetch;

  async function callBackend(
    pluginName: string,
    route: string,
    body: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const { port, secrets } = await dependencies.prepareRpc(pluginName);
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
    for (const [key, value] of Object.entries(secrets)) headers[`x-plugin-secret-${key.toLowerCase()}`] = String(value);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const forwardAbort = () => controller.abort();
    signal?.addEventListener('abort', forwardAbort, { once: true });
    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}${route}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
      if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) throw new Error('response is larger than 1 MiB');
      if (!text.trim()) return {};
      try { return JSON.parse(text); } catch { return text; }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }

  function hookCallback(pluginName: string, hook: PluginAgentHook, context: AgentExtensionContext): AgentHookCallback {
    return async (input, toolUseId, options) => {
      try {
        const result = await callBackend(
          pluginName,
          `/claude-hooks/${hook.event}`,
          { event: hook.event, input, toolUseId: toolUseId ?? null, sessionId: context.sessionId, cwd: context.cwd },
          hook.timeoutMs,
          options?.signal,
        );
        return sanitizeHookOutput(hook.event, result);
      } catch (error) {
        const denies = hook.onError === 'deny' && DENYABLE_HOOK_EVENTS.includes(hook.event);
        dependencies.logs.append(
          pluginName,
          'host',
          `${hook.event} hook failed (${errorText(error)})${denies ? '; denied as onError says' : '; continuing'}`,
          'warn',
        );
        return denies ? deniedHookOutput(hook.event, `The "${pluginName}" plugin's ${hook.event} hook failed: ${errorText(error)}`) : {};
      }
    };
  }

  function toolServer(plugin: BridgePlugin, tools: PluginAgentTool[], context: AgentExtensionContext) {
    return createSdkMcpServer({
      name: `claudeweb-plugin-${plugin.name}`,
      version: plugin.version || '0.0.0',
      tools: tools.map((definition) => tool(
        definition.name,
        definition.description,
        zodShapeOf(definition.inputSchema),
        async (args: Record<string, unknown>) => {
          try {
            const result = await callBackend(
              plugin.name,
              `/claude-tools/${definition.name}`,
              { tool: definition.name, input: args, sessionId: context.sessionId, cwd: context.cwd },
              TOOL_CALL_TIMEOUT_MS,
            );
            return toCallToolResult(result);
          } catch (error) {
            dependencies.logs.append(plugin.name, 'host', `Tool ${definition.name} failed: ${errorText(error)}`, 'warn');
            return { content: [{ type: 'text', text: `The ${definition.name} tool failed: ${errorText(error)}` }], isError: true };
          }
        },
      )),
    });
  }

  function claudePluginFolder(plugin: BridgePlugin, folder: string): string | null {
    const root = dependencies.getPluginDirectory(plugin.name);
    if (!root) return null;
    const directory = path.resolve(root, folder);
    const relative = path.relative(path.resolve(root), directory);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
    if (!fs.existsSync(path.join(directory, '.claude-plugin', 'plugin.json'))) {
      dependencies.logs.append(plugin.name, 'host', `Claude Code plugin "${folder}" has no .claude-plugin/plugin.json; not loaded`, 'warn');
      return null;
    }
    return directory;
  }

  function claudePluginName(folder: string, fallback: string): string {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(folder, '.claude-plugin', 'plugin.json'), 'utf8')) as { name?: unknown };
      if (typeof parsed.name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(parsed.name)) return parsed.name;
    } catch { /* fall back to the ClaudeWeb plugin name */ }
    return fallback;
  }

  /** Enabled plugins with agent contributions that apply in `cwd` (project-scoped ones only in their projects). */
  function loadablePlugins(cwd: string | null): Array<{ plugin: BridgePlugin; agent: PluginAgentContributions; granted: Set<string> }> {
    return dependencies.listPlugins()
      .filter((plugin) => plugin.agent && plugin.enabled === true && plugin.compatible !== false)
      .filter((plugin) => plugin.agentScope !== 'projects' || isInsideProjects(cwd, plugin.agentProjects ?? []))
      .map((plugin) => ({ plugin, agent: plugin.agent!, granted: new Set(plugin.grantedPermissions ?? []) }));
  }

  return {
    /** `commands/` folders of the native Claude Code plugins that load in `cwd` (`claude:plugin` granted). */
    commandDirectories(context: { cwd: string | null } = { cwd: null }): PluginCommandDirectory[] {
      const directories: PluginCommandDirectory[] = [];
      for (const { plugin, agent, granted } of loadablePlugins(context.cwd)) {
        if (!agent.claudePlugin || !granted.has('claude:plugin')) continue;
        const folder = claudePluginFolder(plugin, agent.claudePlugin.path);
        if (!folder) continue;
        const directory = path.join(folder, 'commands');
        if (!fs.existsSync(directory)) continue;
        directories.push({ directory, prefix: claudePluginName(folder, plugin.name), pluginName: plugin.name });
      }
      return directories;
    },

    /** Agent SDK additions for one query. Plugins without the matching grant contribute nothing. */
    collect(context: AgentExtensionContext): AgentExtensions {
      const extensions = emptyAgentExtensions();
      const prompts: string[] = [];
      for (const { plugin, agent, granted } of loadablePlugins(context.cwd)) {

        if (granted.has('claude:plugin')) {
          if (agent.claudePlugin) {
            const folder = claudePluginFolder(plugin, agent.claudePlugin.path);
            if (folder) extensions.plugins.push({ type: 'local', path: folder });
          }
          if (agent.systemPromptAppend && plugin.systemPromptEnabled !== false) prompts.push(agent.systemPromptAppend);
        }

        if (granted.has('agent:hooks')) {
          for (const hook of agent.hooks) {
            const matchers = extensions.hooks[hook.event] ?? [];
            matchers.push({
              ...(hook.matcher ? { matcher: hook.matcher } : {}),
              hooks: [hookCallback(plugin.name, hook, context)],
              // The SDK counts in seconds; the request itself is cut off at timeoutMs.
              timeout: Math.ceil(hook.timeoutMs / 1000) + 1,
            });
            extensions.hooks[hook.event] = matchers;
          }
        }

        if (granted.has('agent:tools') && agent.tools.length > 0) {
          try {
            extensions.mcpServers[`claudeweb-plugin-${plugin.name}`] = toolServer(plugin, agent.tools, context);
          } catch (error) {
            dependencies.logs.append(plugin.name, 'host', `Could not register tools: ${errorText(error)}`, 'error');
          }
        }
      }
      extensions.systemPromptAppend = prompts.join('\n\n');
      return extensions;
    },
  };
}

export type PluginAgentBridge = ReturnType<typeof createPluginAgentBridge>;
