import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import mime from 'mime-types';

import { loginSessionAlive } from '@/modules/auth/index.js';
import { sessionDraftsDb, userDb } from '@/modules/database/index.js';
import { notifyFromPlugin } from '@/modules/notifications/index.js';
import { providerRuntimeService, sessionsService, streamClaudeSideQuestion } from '@/modules/providers/index.js';
import {
  WS_OPEN_STATE,
  chatRunRegistry,
  connectedClients,
  runDetachedChatTurn,
} from '@/modules/websocket/index.js';
import { onRunActivity, setAgentExtensionSource, setPluginCommandDirectorySource } from '@/shared/agent-extensions.js';
import type { LLMProvider } from '@/shared/types.js';

import { createMediaTicketService } from './media-ticket.service.js';
import { createPluginAgentBridge } from './plugin-agent-bridge.service.js';
import { createPluginChatApi } from './plugin-chat-api.service.js';
import { createPluginCliRouter, writeCliToken } from './plugin-cli.routes.js';
import { createPluginConfigService } from './plugin-config.service.js';
import { getSafeFontMimeByPath, HOST_CAPABILITIES, PLUGIN_API_VERSION } from './plugin-contract.js';
import { createPluginDevWatcher } from './plugin-dev-watcher.service.js';
import { createPluginEventService, type PluginAgentEvent } from './plugin-events.service.js';
import { createPluginHostApiRouter } from './plugin-host-api.routes.js';
import { createPluginIndexService } from './plugin-index.service.js';
import { pluginLogs } from './plugin-logs.service.js';
import { createPluginNotificationService } from './plugin-notifications.service.js';
import {
  getHostVersion,
  getPluginPort,
  getPluginProcessState,
  isPluginRunning,
  resetPluginCircuit,
  startPluginServer,
  stopPluginServer,
} from './plugin-process.service.js';
import {
  ensurePluginDataDir,
  getPluginDir,
  getPluginsConfig,
  discardPluginReview,
  installPluginFromSource,
  installReviewedPlugin,
  registerDevPlugin,
  replacePluginFromSource,
  resolvePluginAssetPath,
  savePluginContributionPreferences,
  savePluginPermissions,
  savePluginsConfig,
  scanPlugins,
  stagePluginForReview,
  uninstallPlugin,
  updatePluginFromGit,
} from './plugin-registry.service.js';
import { createPluginServiceBroker } from './plugin-services.service.js';
import { createPluginStorageService } from './plugin-storage.service.js';
import { pluginTokens } from './plugin-token.service.js';
import {
  createPluginMediaRouter,
  createPluginsRouter,
  createPublicAppearanceRouter,
} from './plugins.routes.js';
import { createPluginsService, type PluginHostBroadcast } from './plugins.service.js';
import { createPublicAppearanceService } from './public-appearance.service.js';

/** Pushes a plugin-host notice to every open browser (frame kind `plugin_host`). */
function broadcastPluginHostEvent(message: PluginHostBroadcast): void {
  const payload = JSON.stringify({ kind: 'plugin_host', type: 'plugin_host', ...message });
  connectedClients.forEach((client) => {
    if (client.readyState === WS_OPEN_STATE) client.send(payload);
  });
}

const pluginStorage = createPluginStorageService({
  getDataDir: ensurePluginDataDir,
  onChange: (change) => broadcastPluginHostEvent({ event: 'storage_changed', ...change }),
  onWarning: (pluginName, message) => pluginLogs.append(pluginName, 'host', message, 'warn'),
});

const pluginConfig = createPluginConfigService({
  getDataDir: ensurePluginDataDir,
  getSchema: (pluginName) => scanPlugins().find((plugin) => plugin.name === pluginName)?.configSchema ?? null,
  // Browsers learn that settings changed, never the values: they read them again.
  onChange: (change) => broadcastPluginHostEvent({ event: 'config_changed', ...change }),
  onWarning: (pluginName, message) => pluginLogs.append(pluginName, 'host', message, 'warn'),
});

const pluginIndex = createPluginIndexService({
  readUrls: () => {
    const indexes = getPluginsConfig()._host?.indexes;
    return Array.isArray(indexes) ? indexes.filter((url: unknown): url is string => typeof url === 'string') : [];
  },
  saveUrls: (urls) => {
    const config = getPluginsConfig();
    config._host = config._host && typeof config._host === 'object' ? config._host : {};
    config._host.indexes = urls;
    savePluginsConfig(config);
  },
  listInstalled: () => scanPlugins().map((plugin) => ({ name: plugin.name, version: plugin.version })),
  hostApiVersion: PLUGIN_API_VERSION,
});

const mediaTicketService = createMediaTicketService({
  sessionAlive: loginSessionAlive,
});

const publicAppearanceService = createPublicAppearanceService({
  isPluginAllowed: (pluginName) => {
    const plugin = scanPlugins().find((p) => p.name === pluginName);
    if (!plugin || !plugin.enabled || plugin.publicAppearance !== true) return false;
    const config = getPluginsConfig();
    if (Array.isArray(plugin.slots) && plugin.slots.includes('background')) {
      return config._host?.activeBackgroundPlugin === pluginName;
    }
    return true;
  },
});

/** Whether any enabled plugin exists, and whether one may read chat content; re-read at most every few seconds. */
let audienceCache: { at: number; anyEnabled: boolean; anyChatRead: boolean } = { at: 0, anyEnabled: false, anyChatRead: false };
function pluginAudience(): { anyEnabled: boolean; anyChatRead: boolean } {
  const now = Date.now();
  if (now - audienceCache.at > 5_000) {
    try {
      const enabled = scanPlugins().filter((plugin) => plugin.enabled);
      audienceCache = {
        at: now,
        anyEnabled: enabled.length > 0,
        anyChatRead: enabled.some((plugin) => (plugin.grantedPermissions ?? []).includes('chat:read')),
      };
    } catch {
      audienceCache = { at: now, anyEnabled: false, anyChatRead: false };
    }
  }
  return audienceCache;
}

const pluginEvents = createPluginEventService();
onRunActivity((activity) => pluginEvents.ingest(activity));

/**
 * Sends agent events to open browsers as `plugin_event` frames; the browser hands
 * each plugin the copy its grants allow. Nothing is sent while no plugin is
 * enabled, and streamed text only while some plugin holds `chat:read`.
 */
pluginEvents.subscribe((event: PluginAgentEvent) => {
  const audience = pluginAudience();
  if (!audience.anyEnabled) return;
  if (event.type === 'chat:delta' && !audience.anyChatRead) return;
  const payload = JSON.stringify({ kind: 'plugin_event', type: 'plugin_event', event });
  connectedClients.forEach((client) => {
    if (client.readyState === WS_OPEN_STATE) client.send(payload);
  });
});

const pluginChatApi = createPluginChatApi({
  listRecentSessions: (limit, offset, query) => sessionsService.listRecentSessions(limit, offset, query),
  getSessionDetails: (sessionId) => sessionsService.getSessionDetailsById(sessionId),
  fetchHistory: (sessionId, options) => sessionsService.fetchHistory(sessionId, {
    limit: options.limit ?? undefined,
    offset: options.offset,
  }) as unknown as Promise<Record<string, unknown>>,
  createAppSession: (provider, projectPath, text) => sessionsService.createAppSession(provider as LLMProvider, projectPath, text),
  isSessionBusy: (sessionId) => chatRunRegistry.isProcessing(sessionId) || providerRuntimeService.hasBackgroundWork(sessionId),
  // What a plugin sends is the user's message (chat:write), shown as one.
  runTurn: (input) => runDetachedChatTurn({ ...input, announceUserMessage: true }, { runtime: providerRuntimeService }),
  queueTurn: (userId, sessionId, message) => sessionDraftsDb.appendQueuedMessage(userId, sessionId, message) !== null,
  abortRun: async (sessionId) => {
    // Same steps as the chat gateway's chat.abort.
    const run = chatRunRegistry.getRun(sessionId);
    if (!run || run.status !== 'running') return null;
    const stopped = await providerRuntimeService.abort(run.provider, sessionId);
    chatRunRegistry.completeRunIfCurrent(run, { exitCode: stopped ? 0 : 1, aborted: true });
    return stopped;
  },
  ownerUserId: () => {
    const owner = userDb.getFirstUser();
    return owner ? Number(owner.id) : null;
  },
  streamQuery: (input) => streamClaudeSideQuestion(input),
  logs: pluginLogs,
});

const pluginNotifications = createPluginNotificationService({
  deliver: (userId, message) => notifyFromPlugin({ userId, ...message }),
  ownerUserId: () => {
    const owner = userDb.getFirstUser();
    return owner ? Number(owner.id) : null;
  },
  pluginLabel: (pluginName) => {
    const plugin = scanPlugins().find((candidate) => candidate.name === pluginName);
    return plugin?.displayName || pluginName;
  },
  logs: pluginLogs,
});

const pluginsService = createPluginsService({
  scanPlugins,
  readConfig: getPluginsConfig,
  saveConfig: savePluginsConfig,
  getPluginDirectory: getPluginDir,
  getBundledUsageDirectory: () => {
    const root = process.env.CLAUDEWEB_BUNDLED_PLUGINS_DIR;
    if (!root) return null;
    const directory = path.join(root, 'claude-usage');
    return fs.existsSync(path.join(directory, 'dist/server.js')) ? directory : null;
  },
  resolveAsset: resolvePluginAssetPath,
  assetIsFile: (assetPath) => { try { return fs.statSync(assetPath).isFile(); } catch { return false; } },
  contentType: (assetPath) => getSafeFontMimeByPath(assetPath) || mime.lookup(assetPath) || 'application/octet-stream',
  install: (source, options) => installPluginFromSource(source, options),
  update: updatePluginFromGit,
  review: (source, options) => stagePluginForReview(source, options),
  installReviewed: (reviewId) => installReviewedPlugin(reviewId),
  discardReview: (reviewId) => discardPluginReview(reviewId),
  replace: (pluginName, source, options) => replacePluginFromSource(pluginName, source, options),
  uninstall: async (pluginName, options) => { await uninstallPlugin(pluginName, options); },
  startServer: startPluginServer,
  stopServer: async (pluginName) => { await stopPluginServer(pluginName); },
  getServerPort: getPluginPort,
  isServerRunning: isPluginRunning,
  getProcessState: getPluginProcessState,
  resetCircuit: resetPluginCircuit,
  getHostVersion,
  createMediaTicket: (input) => mediaTicketService.createTicket(input),
  resolveMediaTicket: (pluginName, ticketId) => mediaTicketService.resolveTicket(pluginName, ticketId),
  revokeMediaTickets: (pluginName) => mediaTicketService.revokeForPlugin(pluginName),
  storePublicAppearanceMedia: (buffer) => publicAppearanceService.storeMediaBuffer(buffer),
  publishPublicAppearance: (pluginName, payload) => publicAppearanceService.publish(pluginName, payload),
  clearPublicAppearance: (pluginName) => publicAppearanceService.clear(pluginName),
  savePermissions: savePluginPermissions,
  saveContributionPreferences: savePluginContributionPreferences,
  registerDev: registerDevPlugin,
  storage: pluginStorage,
  logs: pluginLogs,
  chatApi: pluginChatApi,
  events: pluginEvents,
  config: pluginConfig,
  index: pluginIndex,
  notifications: pluginNotifications,
  onPluginsChanged: () => syncPluginDevWatchers(),
  broadcast: broadcastPluginHostEvent,
  logError: (message, error) => console.error(message, error),
});

const pluginServices = createPluginServiceBroker({
  listPlugins: () => scanPlugins(),
  prepareRpc: (pluginName) => pluginsService.prepareRpc(pluginName),
  logs: pluginLogs,
});

const agentBridge = createPluginAgentBridge({
  listPlugins: () => scanPlugins(),
  getPluginDirectory: getPluginDir,
  prepareRpc: (pluginName) => pluginsService.prepareRpc(pluginName),
  logs: pluginLogs,
});
setAgentExtensionSource((context) => agentBridge.collect(context));
setPluginCommandDirectorySource((context) => agentBridge.commandDirectories(context));

const devWatcher = createPluginDevWatcher({
  readManifest: (pluginName) => scanPlugins().find((plugin) => plugin.name === pluginName) ?? null,
  onReload: (pluginName, scopes, files) => {
    pluginsService.reloadDev(pluginName, scopes, files).catch((error) => {
      pluginLogs.append(pluginName, 'host', `Development reload failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
    });
  },
  onError: (pluginName, message) => pluginLogs.append(pluginName, 'host', message, 'warn'),
});

/** Watches every registered development plugin directory (called at boot and after installs/removals). */
export function syncPluginDevWatchers(): void {
  try {
    devWatcher.sync(scanPlugins()
      .filter((plugin) => plugin.dev && typeof plugin.devPath === 'string')
      .map((plugin) => ({ name: plugin.name, dir: plugin.devPath as string })));
  } catch (error) {
    console.warn('[Plugins] Could not watch development plugins:', error instanceof Error ? error.message : error);
  }
}

/** Stops development watchers during shutdown. */
export function closePluginDevWatchers(): void {
  devWatcher.closeAll();
}

const CLI_TOKEN_PATH = path.join(os.homedir(), '.claudeweb', 'cli-token');
let cliToken: string | null = null;

/** Writes a new token for `claudeweb plugins …` (called once the server listens). */
export function writePluginCliToken(): void {
  try {
    cliToken = writeCliToken(CLI_TOKEN_PATH);
  } catch (error) {
    console.warn('[Plugins] Could not write the CLI token:', error instanceof Error ? error.message : error);
  }
}

/** `claudeweb plugins …` from this machine: loopback only, with the token above (mounted at /api/plugin-cli). */
export const pluginCliRoutes = createPluginCliRouter({
  token: () => cliToken,
  list: () => scanPlugins().map((plugin) => ({
    name: plugin.name,
    displayName: plugin.displayName || plugin.name,
    version: plugin.version || '0.0.0',
    enabled: plugin.enabled === true,
    dev: plugin.dev === true,
    devPath: typeof plugin.devPath === 'string' ? plugin.devPath : null,
  })),
  registerDev: async (directory) => {
    const result = await pluginsService.registerDev(directory);
    // Open pages read the list again and load it, as after a dev reload.
    broadcastPluginHostEvent({ event: 'dev_reload', pluginName: result.plugin.name, scopes: ['manifest'], files: [] });
    return result as { plugin: Record<string, unknown> & { name: string } };
  },
  reloadDev: async (pluginName) => {
    if (!scanPlugins().some((plugin) => plugin.name === pluginName && plugin.dev)) return false;
    await pluginsService.reloadDev(pluginName, ['manifest'], []);
    return true;
  },
});

/** Authenticated plugin router assembled with filesystem, loader, process and ticket adapters. */
export const pluginsRoutes = createPluginsRouter(pluginsService);

/** Scoped ticket-authenticated media streaming router (mounted before bearer middleware). */
export const pluginMediaRoutes = createPluginMediaRouter(pluginsService);

/** Unauthenticated public login-screen appearance router. */
export const publicAppearanceRoutes = createPublicAppearanceRouter(publicAppearanceService);

/** Host API for plugin backends, authenticated by CLAUDEWEB_PLUGIN_TOKEN (mounted at /api/plugin-host). */
export const pluginHostApiRoutes = createPluginHostApiRouter({
  resolveToken: (token) => pluginTokens.resolve(token),
  getPluginAccess: (pluginName) => pluginsService.getPluginAccess(pluginName),
  storage: pluginStorage,
  logs: pluginLogs,
  hostInfo: () => ({ version: getHostVersion(), apiVersion: PLUGIN_API_VERSION, capabilities: [...HOST_CAPABILITIES] }),
  chat: pluginChatApi,
  events: pluginEvents,
  config: pluginConfig,
  services: pluginServices,
  notifications: pluginNotifications,
});
