import { getPluginPermissionState } from '@/modules/plugins/pluginRuntime';
import type { Plugin } from '@/shared/types';

/**
 * Message text, tool input and tool results reach a plugin view only when the
 * user granted it `chat:read`. Without it, views get names and ids only.
 */
export function pluginCanReadChat(plugin: Pick<Plugin, 'permissions' | 'grantedPermissions' | 'pendingPermissions'>): boolean {
  return getPluginPermissionState(plugin).granted.includes('chat:read');
}
