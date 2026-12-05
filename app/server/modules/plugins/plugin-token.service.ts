import { randomBytes } from 'node:crypto';

/**
 * Opaque per-plugin tokens handed to plugin backends as CLAUDEWEB_PLUGIN_TOKEN.
 * A token identifies one plugin only; what it may do is decided per request from
 * the plugin's current grants, so granting or revoking takes effect immediately.
 * Tokens live in memory and are replaced on every backend start.
 */
export function createPluginTokenService() {
  const byToken = new Map<string, string>();
  const byPlugin = new Map<string, string>();

  return {
    issue(pluginName: string): string {
      const previous = byPlugin.get(pluginName);
      if (previous) byToken.delete(previous);
      const token = `cwpt_${randomBytes(32).toString('base64url')}`;
      byToken.set(token, pluginName);
      byPlugin.set(pluginName, token);
      return token;
    },

    /** Revokes the plugin's token; when `token` is given, only if it is still the current one. */
    revoke(pluginName: string, token?: string): void {
      const current = byPlugin.get(pluginName);
      if (!current || (token && token !== current)) return;
      byToken.delete(current);
      byPlugin.delete(pluginName);
    },

    resolve(token: unknown): string | null {
      if (typeof token !== 'string' || !/^cwpt_[A-Za-z0-9_-]{43}$/.test(token)) return null;
      return byToken.get(token) ?? null;
    },

    clearAll(): void {
      byToken.clear();
      byPlugin.clear();
    },
  };
}

export type PluginTokenService = ReturnType<typeof createPluginTokenService>;

/** Shared instance: issued by the process manager, checked by the host API. */
export const pluginTokens = createPluginTokenService();
