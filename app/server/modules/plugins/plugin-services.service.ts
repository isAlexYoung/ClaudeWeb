import { AppError } from '@/shared/utils.js';

import type { PluginProvidedService } from './plugin-ecosystem-contract.js';
import type { PluginLogService } from './plugin-logs.service.js';

const SERVICE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const METHOD_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const CALL_TIMEOUT_MS = 30_000;
const MAX_REPLY_BYTES = 4 * 1024 * 1024;

export type ServiceProviderPlugin = {
  name: string;
  version?: string;
  enabled?: boolean;
  compatible?: boolean;
  provides?: PluginProvidedService[];
};

type BrokerDependencies = {
  listPlugins(): ServiceProviderPlugin[];
  /** Starts the provider's backend when needed; returns its port and the user's secrets for it. */
  prepareRpc(pluginName: string): Promise<{ port: number; secrets: Record<string, unknown> }>;
  logs: PluginLogService;
  fetch?: typeof fetch;
};

/**
 * Backend half of `host.services` (capability `services-v1`): forwards a call
 * from one plugin's backend to the backend of the plugin that `provides` the
 * service with `server: true`, as `POST /claudeweb-services/<name>/<method>`.
 * Browser services never pass through here; plugins hand those over in the page.
 */
export function createPluginServiceBroker(dependencies: BrokerDependencies) {
  const fetchImpl = dependencies.fetch ?? globalThis.fetch;

  function findProvider(serviceName: string) {
    for (const plugin of dependencies.listPlugins()) {
      if (plugin.enabled !== true || plugin.compatible === false) continue;
      const service = plugin.provides?.find((candidate) => candidate.name === serviceName);
      if (service) return { plugin, service };
    }
    return null;
  }

  function checkName(serviceName: string): void {
    if (!SERVICE_NAME_PATTERN.test(serviceName)) {
      throw new AppError('Invalid service name', { code: 'INVALID_PLUGIN_SERVICE', statusCode: 400 });
    }
  }

  return {
    /** Who provides a service, or `available: false`. */
    describe(serviceName: string) {
      checkName(serviceName);
      const found = findProvider(serviceName);
      if (!found) return { name: serviceName, available: false, provider: null, version: null, server: false };
      return {
        name: serviceName,
        available: true,
        provider: found.plugin.name,
        version: found.service.version,
        server: found.service.server,
        description: found.service.description,
      };
    },

    async call(callerName: string, serviceName: string, method: string, args: unknown) {
      checkName(serviceName);
      if (!METHOD_PATTERN.test(method)) {
        throw new AppError('Invalid service method', { code: 'INVALID_PLUGIN_SERVICE', statusCode: 400 });
      }
      const found = findProvider(serviceName);
      if (!found || !found.service.server) {
        throw new AppError(`No enabled plugin provides the backend service "${serviceName}"`, {
          code: 'PLUGIN_SERVICE_UNAVAILABLE',
          statusCode: 503,
          details: { service: serviceName },
        });
      }
      const body = JSON.stringify({ service: serviceName, method, args: args === undefined ? null : args, caller: callerName });
      if (Buffer.byteLength(body) > found.service.maxRequestBytes) {
        throw new AppError(`The call is larger than the ${found.service.maxRequestBytes} bytes "${serviceName}" accepts`, {
          code: 'PLUGIN_SERVICE_TOO_LARGE',
          statusCode: 413,
        });
      }
      const provider = found.plugin.name;
      const { port, secrets } = await dependencies.prepareRpc(provider);
      const headers: Record<string, string> = { 'content-type': 'application/json', 'x-claudeweb-caller': callerName };
      for (const [key, value] of Object.entries(secrets)) headers[`x-plugin-secret-${key.toLowerCase()}`] = String(value);
      const startedAt = Date.now();
      const label = `${serviceName}.${method}`;
      let response: Response;
      try {
        response = await fetchImpl(`http://127.0.0.1:${port}/claudeweb-services/${encodeURIComponent(serviceName)}/${encodeURIComponent(method)}`, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        dependencies.logs.append(provider, 'host', `Service call ${label} from ${callerName} failed: ${reason}`, 'warn');
        throw new AppError(`"${provider}" did not answer ${label}`, { code: 'PLUGIN_SERVICE_FAILED', statusCode: 502 });
      }
      const text = await response.text();
      if (Buffer.byteLength(text) > MAX_REPLY_BYTES) {
        throw new AppError(`The reply to ${label} is too large`, { code: 'PLUGIN_SERVICE_FAILED', statusCode: 502 });
      }
      let data: unknown = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      const elapsed = Date.now() - startedAt;
      if (!response.ok) {
        const message = data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `HTTP ${response.status}`;
        dependencies.logs.append(provider, 'host', `Service call ${label} from ${callerName} failed in ${elapsed} ms: ${message}`, 'warn');
        throw new AppError(`${label} failed: ${message}`, {
          code: 'PLUGIN_SERVICE_FAILED',
          statusCode: response.status === 404 ? 404 : 502,
          details: { provider, status: response.status },
        });
      }
      dependencies.logs.append(provider, 'host', `Service call ${label} from ${callerName} answered in ${elapsed} ms`);
      const result = data && typeof data === 'object' && 'result' in (data as Record<string, unknown>)
        ? (data as { result: unknown }).result
        : data;
      return { service: serviceName, provider, method, result };
    },
  };
}

export type PluginServiceBroker = ReturnType<typeof createPluginServiceBroker>;
