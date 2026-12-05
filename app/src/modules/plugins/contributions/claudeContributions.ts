import type { Plugin } from '@/shared/types';

/** Whether a plugin adds anything to Claude itself (native plugin, hooks, tools or system prompt text). */
export function hasClaudeContributions(plugin: Pick<Plugin, 'agent'>): boolean {
  const agent = plugin.agent;
  return Boolean(agent && (agent.claudePlugin || agent.hooks.length > 0 || agent.tools.length > 0 || agent.systemPromptAppend));
}

/** Whether `permission` is in effect for the plugin: it is turned on and the user granted it. */
export function claudePermissionActive(plugin: Pick<Plugin, 'enabled' | 'grantedPermissions'>, permission: string): boolean {
  return plugin.enabled && (plugin.grantedPermissions ?? []).includes(permission);
}
