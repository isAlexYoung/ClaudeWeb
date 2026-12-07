import { listCmcpConnectors } from '@/modules/auth/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { readClaudeMcpConnections } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { resolveMcpConnections } from '@/modules/providers/services/mcp-connection-status.service.js';
import type { LLMProvider, McpScope, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';


export const providerMcpService = {
  /** Used by extension cards to change runtime availability without losing credentials. */
  async setProviderMcpEnabled(providerName: string, input: { name: string; scope?: McpScope; workspacePath?: string; enabled: boolean }): Promise<void> {
    const provider = providerRegistry.resolveProvider(providerName);
    await provider.mcp.setServerEnabled(input);
  },
  /** Lists effective scoped configuration with live status; never starts an MCP process. */
  async listConnections(providerName: string, options: { workspacePath?: string; sessionId?: string }) {
    const scopes = await this.listProviderMcpServers(providerName, options);
    const effective = new Map([...scopes.user, ...scopes.project, ...scopes.local].map((server) => [server.name, server]));
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Null: no running Claude process for this session, so ordinary servers are not started yet.
    const runtime = providerName === 'claude' ? await Promise.race([
      readClaudeMcpConnections(options.sessionId).catch(() => []),
      new Promise<[]>(resolve => { timer = setTimeout(() => resolve([]), 2000); }),
    ]).finally(() => clearTimeout(timer)) : null;
    const servers = await resolveMcpConnections([...effective.values()].filter(server => server.enabled !== false), runtime);
    if (providerName !== 'claude') return servers;
    const named = new Map(servers.map((server) => [server.name, server]));
    for (const device of listCmcpConnectors()) {
      const name = 'cmcp-pc-' + device.id;
      const connection = named.get(name);
      named.set(name, {
        name, deviceId: device.id, label: device.label, nickname: device.nickname,
        mcpAllowed: device.allowed, platform: device.platform, routes: connection?.routes ?? [device.route],
        status: device.allowed ? connection?.status ?? 'disconnected' : 'disconnected',
      });
    }
    return [...named.values()];
  },
  /**
   * Lists MCP servers for one provider grouped by supported scopes.
   */
  async listProviderMcpServers(
    providerName: string,
    options?: { workspacePath?: string },
  ): Promise<Record<McpScope, ProviderMcpServer[]>> {
    const provider = providerRegistry.resolveProvider(providerName);
    return provider.mcp.listServers(options);
  },

  /**
   * Lists MCP servers for one provider scope.
   */
  async listProviderMcpServersForScope(
    providerName: string,
    scope: McpScope,
    options?: { workspacePath?: string },
  ): Promise<ProviderMcpServer[]> {
    const provider = providerRegistry.resolveProvider(providerName);
    return provider.mcp.listServersForScope(scope, options);
  },

  /**
   * Adds or updates one provider MCP server.
   */
  async upsertProviderMcpServer(
    providerName: string,
    input: UpsertProviderMcpServerInput,
  ): Promise<ProviderMcpServer> {
    const provider = providerRegistry.resolveProvider(providerName);
    return provider.mcp.upsertServer(input);
  },

  /**
   * Removes one provider MCP server.
   */
  async removeProviderMcpServer(
    providerName: string,
    input: { name: string; scope?: McpScope; workspacePath?: string },
  ): Promise<{ removed: boolean; provider: LLMProvider; name: string; scope: McpScope }> {
    const provider = providerRegistry.resolveProvider(providerName);
    return provider.mcp.removeServer(input);
  },

  /**
   * Adds one HTTP/stdio MCP server to every provider.
   */
  async addMcpServerToAllProviders(
    input: Omit<UpsertProviderMcpServerInput, 'scope'> & { scope?: Exclude<McpScope, 'local'> },
  ): Promise<Array<{ provider: LLMProvider; created: boolean; error?: string }>> {
    if (input.transport !== 'stdio' && input.transport !== 'http') {
      throw new AppError('Global MCP add supports only "stdio" and "http".', {
        code: 'INVALID_GLOBAL_MCP_TRANSPORT',
        statusCode: 400,
      });
    }

    const scope = input.scope ?? 'project';
    const results: Array<{ provider: LLMProvider; created: boolean; error?: string }> = [];
    const providers = providerRegistry.listProviders();
    for (const provider of providers) {
      try {
        await provider.mcp.upsertServer({ ...input, scope });
        results.push({ provider: provider.id, created: true });
      } catch (error) {
        results.push({
          provider: provider.id,
          created: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    return results;
  },

  /**
   * Removes one MCP server from every provider. Mirrors `addMcpServerToAllProviders`
   * by iterating the live provider registry, so callers stay in sync with which
   * providers exist instead of maintaining their own provider list.
   */
  async removeMcpServerFromAllProviders(
    input: { name: string; scope?: McpScope; workspacePath?: string },
  ): Promise<Array<{ provider: LLMProvider; removed: boolean; error?: string }>> {
    const results: Array<{ provider: LLMProvider; removed: boolean; error?: string }> = [];
    const providers = providerRegistry.listProviders();
    for (const provider of providers) {
      try {
        const result = await provider.mcp.removeServer(input);
        results.push({ provider: provider.id, removed: result.removed });
      } catch (error) {
        results.push({
          provider: provider.id,
          removed: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    return results;
  },
};
