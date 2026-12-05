import { AppError } from '@/shared/utils.js';

import {
  HOST_CAPABILITIES,
  PLUGIN_API_VERSION,
  PLUGIN_PERMISSIONS,
  type PluginFontManifestEntry,
  type PublicAppearanceState,
} from './plugin-contract.js';
import type { PluginChatApi } from './plugin-chat-api.service.js';
import type { PluginConfigService } from './plugin-config.service.js';
import type { DevReloadScope } from './plugin-dev-watcher.service.js';
import { eventForPlugin, type PluginEventService } from './plugin-events.service.js';
import type { PluginIndexService } from './plugin-index.service.js';
import type { PluginLogLevel, PluginLogService } from './plugin-logs.service.js';
import type { PluginNotificationService } from './plugin-notifications.service.js';
import type { PluginStorageService } from './plugin-storage.service.js';

type PluginManifest = Record<string, unknown> & {
  name: string;
  dirName?: string;
  enabled?: boolean;
  entry?: string | null;
  server?: unknown;
  slots?: string[];
  slot?: string | null;
  fonts?: PluginFontManifestEntry[];
  compatible?: boolean;
  incompatibilityReason?: string | null;
  publicAppearance?: boolean;
  permissions?: string[];
  grantedPermissions?: string[];
  pendingPermissions?: string[];
  dev?: boolean;
  devPath?: string | null;
};

/** Realtime notice pushed to every open browser (WebSocket frame kind `plugin_host`). */
export type PluginHostBroadcast =
  | { event: 'dev_reload'; pluginName: string; scopes: DevReloadScope[]; files: string[] }
  | { event: 'permissions_changed'; pluginName: string }
  | { event: 'storage_changed'; pluginName: string; key: string; revision: number; deleted: boolean }
  | { event: 'config_changed'; pluginName: string; revision: number; keys: string[] };

/** What the install confirmation shows before anything from the source runs. */
/** What a plugin index pinned an entry to; checked before any of its files are used. */
export type PinnedSource = { commit?: string | null; integrity?: string | null };

/**
 * How to fetch an index entry: a git source pinned to a commit is fetched at that commit
 * (whatever `#ref` its URL carries), and the commit or npm digest is checked on arrival.
 */
export function indexEntrySource(entry: { source: string; directory: string | null; commit?: string | null; integrity?: string | null }) {
  const source = entry.commit && !entry.source.startsWith('npm:')
    ? `${entry.source.replace(/#.*$/, '')}#${entry.commit}`
    : entry.source;
  const expect: PinnedSource = {};
  if (entry.commit) expect.commit = entry.commit;
  if (entry.integrity) expect.integrity = entry.integrity;
  return { source, options: { directory: entry.directory ?? null, expect } };
}
const pinNote = (entry: { commit?: string | null; integrity?: string | null }) => (
  entry.commit ? ', commit verified' : entry.integrity ? ', digest verified' : ', not pinned'
);

export type PluginInstallReview = {
  id: string;
  expiresAt: number;
  source: string;
  plugin: Record<string, unknown> & { name: string; permissions: string[] };
  build: { installsDependencies: boolean; buildScript: string | null };
  /** `offer`: an added index has a fitting version, so the confirmation can install it as well. */
  dependencies: Array<{ name: string; range?: string; status: string; offer?: { indexUrl: string; version: string } | null }>;
};

type HostPluginConfig = {
  activeBackgroundPlugin?: string | null;
  overlayOrder?: string[];
};

type PluginConfigEntry = {
  enabled?: boolean;
  secrets?: Record<string, unknown>;
};

type PluginConfig = Record<string, PluginConfigEntry | HostPluginConfig | undefined> & {
  _host?: HostPluginConfig;
};

type PluginProcessState = {
  running: boolean;
  lastError: string | null;
  circuitOpen: boolean;
};

type PluginDependencies = {
  scanPlugins(): PluginManifest[];
  readConfig(): PluginConfig;
  saveConfig(config: PluginConfig): void;
  getPluginDirectory(pluginName: string): string | null;
  /** Reviewed local-history implementation, independent of user-installed plugin versions. */
  getBundledUsageDirectory?(): string | null;
  resolveAsset(pluginName: string, assetPath: string): string | null;
  assetIsFile(assetPath: string): boolean;
  contentType(assetPath: string): string;
  /** Installs from a git URL (`#<tag|commit>` pins a version), `npm:<package>@<range>`, or an uploaded archive. */
  install(source: string, options?: { directory?: string | null; upload?: Buffer; filename?: string | null; expect?: PinnedSource }): Promise<unknown>;
  update(pluginName: string): Promise<unknown>;
  /**
   * Install confirmation: fetches a source and reads its manifest without running
   * anything (`review`), then builds and installs it once the user agreed
   * (`installReviewed`) or removes it (`discardReview`).
   */
  review?(source: string, options?: { directory?: string | null; upload?: Buffer; filename?: string | null; language?: string | null; expect?: PinnedSource }): Promise<PluginInstallReview>;
  installReviewed?(reviewId: string): Promise<unknown>;
  discardReview?(reviewId: string): Promise<boolean>;
  /** Replaces an installed plugin with the version at `source` (index updates). */
  replace?(pluginName: string, source: string, options?: { directory?: string | null; expect?: PinnedSource }): Promise<unknown>;
  uninstall(pluginName: string, options?: { removeData?: boolean }): Promise<unknown>;
  startServer(pluginName: string, pluginDirectory: string, serverConfig: unknown): Promise<number>;
  stopServer(pluginName: string): Promise<void>;
  getServerPort(pluginName: string): number | undefined;
  isServerRunning(pluginName: string): boolean;
  getProcessState?(pluginName: string): PluginProcessState;
  resetCircuit?(pluginName: string): void;
  getHostVersion?(): string;
  createMediaTicket?(input: { pluginName: string; path: unknown; sessionId: string; ttlMs?: unknown }): {
    ticketId: string;
    url: string;
    expiresAt: number;
  };
  resolveMediaTicket?(pluginName: string, ticketId: string): { normalizedPath: string; sessionId: string } | null;
  revokeMediaTickets?(pluginName: string): number;
  storePublicAppearanceMedia?(buffer: Buffer): { hash: string; mimeType: string; bytes: number };
  publishPublicAppearance?(pluginName: string, payload: unknown): PublicAppearanceState;
  clearPublicAppearance?(pluginName?: string): boolean;
  savePermissions?(pluginName: string, granted: unknown): { declared: string[]; granted: string[]; pending: string[] };
  saveContributionPreferences?(pluginName: string, update: unknown): {
    hiddenViews: string[];
    keybindingOverrides: Record<string, string | null>;
    systemPromptEnabled?: boolean;
    agentScope?: 'global' | 'projects';
    agentProjects?: string[];
  };
  registerDev?(directory: unknown): unknown;
  storage?: PluginStorageService;
  logs?: PluginLogService;
  /** Sessions, chat and `claude.query` for plugins (API v3, Phase C). */
  chatApi?: PluginChatApi;
  events?: PluginEventService;
  /** Settings declared by `configSchema` (API v3, Phase D). */
  config?: PluginConfigService;
  /** Plugin indexes the user added (Settings > Extensions > Discover). */
  index?: PluginIndexService;
  /** Notifications plugins send with the `notifications` permission. */
  notifications?: PluginNotificationService;
  /** Called after the set of installed plugins changes (e.g. to re-sync development watchers). */
  onPluginsChanged?(): void;
  broadcast?(message: PluginHostBroadcast): void;
  logError(message: string, error: unknown): void;
};

const CLIENT_LOG_LEVELS = new Set<PluginLogLevel>(['info', 'warn', 'error']);

function validatePluginName(pluginName: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(pluginName)) {
    throw new AppError('Invalid plugin name', { code: 'INVALID_PLUGIN_NAME', statusCode: 400 });
  }
}

function normalizePluginManifest(value: unknown): PluginManifest {
  if (typeof value !== 'object' || value === null) {
    throw new AppError('Plugin manifest is invalid', {
      code: 'INVALID_PLUGIN_MANIFEST',
      statusCode: 400,
    });
  }
  const manifest = value as Record<string, unknown>;
  if (typeof manifest.name !== 'string') {
    throw new AppError('Plugin manifest is missing its name', {
      code: 'INVALID_PLUGIN_MANIFEST',
      statusCode: 400,
    });
  }
  return manifest as PluginManifest;
}

function slotsOf(plugin: PluginManifest): string[] {
  if (Array.isArray(plugin.slots)) {
    if (plugin.slots.length > 0) return plugin.slots;
    if ((Array.isArray(plugin.fonts) && plugin.fonts.length > 0) || plugin.slot === null) {
      return [];
    }
  }
  if (plugin.slot === null) return [];
  if (!plugin.slot && Array.isArray(plugin.fonts) && plugin.fonts.length > 0) return [];
  return [typeof plugin.slot === 'string' && plugin.slot ? plugin.slot : 'tab'];
}

function readEntry(config: PluginConfig, name: string): PluginConfigEntry {
  const raw = config[name];
  if (raw && typeof raw === 'object' && name !== '_host') {
    return raw as PluginConfigEntry;
  }
  return {};
}

function ensureHostSection(config: PluginConfig): HostPluginConfig {
  if (!config._host || typeof config._host !== 'object') {
    config._host = { activeBackgroundPlugin: null, overlayOrder: [] };
  }
  if (!Array.isArray(config._host.overlayOrder)) {
    config._host.overlayOrder = [];
  }
  return config._host;
}

/** Creates plugin-management workflows around loader, process, media-ticket and public-appearance adapters. */
export function createPluginsService(dependencies: PluginDependencies) {
  async function startServerIfAvailable(plugin: PluginManifest): Promise<void> {
    if (!plugin.server || plugin.compatible === false || dependencies.isServerRunning(plugin.name)) return;
    const pluginDirectory = dependencies.getPluginDirectory(plugin.name);
    if (!pluginDirectory) return;
    try {
      await dependencies.startServer(plugin.name, pluginDirectory, plugin.server);
    } catch (error) {
      dependencies.logError(`Failed to start plugin server for ${plugin.name}`, error);
    }
  }

  function findActiveBackgroundOwner(plugins: PluginManifest[], config: PluginConfig): string | null {
    const candidate = typeof config._host?.activeBackgroundPlugin === 'string'
      ? config._host.activeBackgroundPlugin
      : null;
    if (!candidate) return null;
    const match = plugins.find((p) => p.name === candidate);
    if (!match || !match.enabled || !slotsOf(match).includes('background')) return null;
    return candidate;
  }

  function findPlugin(pluginName: string): PluginManifest {
    validatePluginName(pluginName);
    const plugin = dependencies.scanPlugins().find((candidate) => candidate.name === pluginName);
    if (!plugin) throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
    return plugin;
  }

  /** Server-side permission check shared by the browser routes; the host API checks the same grants. */
  function requireGranted(pluginName: string, permission: string): PluginManifest {
    const plugin = findPlugin(pluginName);
    if (!plugin.enabled) throw new AppError('Plugin is disabled', { code: 'PLUGIN_DISABLED', statusCode: 403 });
    if (!(plugin.grantedPermissions ?? []).includes(permission)) {
      dependencies.logs?.append(pluginName, 'host', `Denied browser request: permission "${permission}" has not been granted`, 'warn');
      throw new AppError(`Permission "${permission}" has not been granted to this plugin`, {
        code: 'PLUGIN_PERMISSION_DENIED',
        statusCode: 403,
        details: { permission },
      });
    }
    return plugin;
  }

  function requireChatApi(): PluginChatApi {
    if (!dependencies.chatApi) {
      throw new AppError('The plugin chat API is unavailable', { code: 'PLUGIN_CHAT_UNAVAILABLE', statusCode: 503 });
    }
    return dependencies.chatApi;
  }

  function requireStorage(): PluginStorageService {
    if (!dependencies.storage) {
      throw new AppError('Plugin storage is unavailable', { code: 'PLUGIN_STORAGE_UNAVAILABLE', statusCode: 503 });
    }
    return dependencies.storage;
  }

  function requireConfig(): PluginConfigService {
    if (!dependencies.config) {
      throw new AppError('Plugin settings are unavailable', { code: 'PLUGIN_CONFIG_UNAVAILABLE', statusCode: 503 });
    }
    return dependencies.config;
  }

  function requireIndex(): PluginIndexService {
    if (!dependencies.index) {
      throw new AppError('Plugin indexes are unavailable', { code: 'PLUGIN_INDEX_UNAVAILABLE', statusCode: 503 });
    }
    return dependencies.index;
  }

  /** Marks the missing or too-old dependencies an added plugin index can supply. */
  async function withDependencyOffers(review: PluginInstallReview): Promise<PluginInstallReview> {
    const index = dependencies.index;
    if (!index || !Array.isArray(review.dependencies)) return review;
    const enriched = await Promise.all(review.dependencies.map(async (dependency) => {
      if ((dependency.status !== 'missing' && dependency.status !== 'version') || typeof dependency.range !== 'string') return dependency;
      return { ...dependency, offer: await index.offer(dependency.name, dependency.range).catch(() => null) };
    }));
    return { ...review, dependencies: enriched };
  }

  /** Enabled plugins whose `dependencies` name `pluginName`. */
  function dependentsOf(pluginName: string) {
    return dependencies.scanPlugins()
      .filter((plugin) => plugin.name !== pluginName && plugin.enabled === true)
      .filter((plugin) => {
        const declared = (plugin as { dependencies?: unknown }).dependencies;
        return Boolean(declared && typeof declared === 'object' && Object.prototype.hasOwnProperty.call(declared, pluginName));
      })
      .map((plugin) => ({ name: plugin.name, displayName: plugin.displayName || plugin.name }));
  }

  /** The install response: the plugin as scanned (with its dependency state) so the page can ask for what is missing. */
  function installResult(plugin: PluginManifest) {
    const scanned = dependencies.scanPlugins().find((candidate) => candidate.name === plugin.name);
    const dependencyState = Array.isArray(scanned?.dependencyState) ? scanned.dependencyState as Array<{ status: string }> : [];
    return {
      success: true,
      plugin: scanned ?? plugin,
      missingDependencies: dependencyState.filter((dependency) => dependency.status !== 'ok'),
    };
  }

  function requireReview() {
    if (!dependencies.review || !dependencies.installReviewed || !dependencies.discardReview) {
      throw new AppError('Install confirmation is unavailable', { code: 'PLUGIN_REVIEW_UNAVAILABLE', statusCode: 503 });
    }
    return { review: dependencies.review, installReviewed: dependencies.installReviewed, discardReview: dependencies.discardReview };
  }

  /** Log lines to write once a reviewed install is confirmed (e.g. which index it came from). */
  const reviewNotes = new Map<string, string>();

  function languageOf(value: unknown): string | null {
    return typeof value === 'string' && /^[A-Za-z0-9-]{1,20}$/.test(value) ? value : null;
  }

  /** Shared post-install steps for git and development plugins: slot bookkeeping and backend start. */
  async function afterInstall(plugin: PluginManifest): Promise<void> {
    const plugins = dependencies.scanPlugins();
    const config = dependencies.readConfig();
    const hostConfig = ensureHostSection(config);
    const slots = slotsOf(plugin);
    let configChanged = false;

    if (slots.includes('background') && !findActiveBackgroundOwner(plugins, config)) {
      hostConfig.activeBackgroundPlugin = plugin.name;
      configChanged = true;
    }
    if (slots.includes('overlay') && !hostConfig.overlayOrder!.includes(plugin.name)) {
      hostConfig.overlayOrder!.push(plugin.name);
      configChanged = true;
    }
    if (configChanged) {
      dependencies.saveConfig(config);
    }
    dependencies.onPluginsChanged?.();
    const installed = plugins.find((candidate) => candidate.name === plugin.name) ?? plugin;
    if (installed.enabled !== false) await startServerIfAvailable(installed);
  }

  function requirePublicAppearancePlugin(pluginName: string): PluginManifest {
    validatePluginName(pluginName);
    const plugins = dependencies.scanPlugins();
    const plugin = plugins.find((candidate) => candidate.name === pluginName);
    if (!plugin) throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
    if (!plugin.enabled) throw new AppError('Plugin is disabled', { code: 'PLUGIN_DISABLED', statusCode: 403 });
    if (plugin.publicAppearance !== true) {
      throw new AppError('Plugin does not declare publicAppearance capability in manifest.json', {
        code: 'PUBLIC_APPEARANCE_NOT_DECLARED',
        statusCode: 403,
      });
    }
    const config = dependencies.readConfig();
    if (slotsOf(plugin).includes('background')) {
      const activeOwner = findActiveBackgroundOwner(plugins, config);
      if (activeOwner && activeOwner !== pluginName) {
        throw new AppError('Only the active background plugin may update login appearance', {
          code: 'BACKGROUND_SLOT_NOT_ACTIVE',
          statusCode: 409,
        });
      }
    }
    return plugin;
  }

  return {
    list() {
      const plugins = dependencies.scanPlugins();
      const config = dependencies.readConfig();
      const activeBackgroundPlugin = findActiveBackgroundOwner(plugins, config);
      return {
        plugins: plugins.map((plugin) => {
          const proc = dependencies.getProcessState?.(plugin.name);
          const serverRunning = plugin.server ? dependencies.isServerRunning(plugin.name) : false;
          return {
            ...plugin,
            activeBackground: plugin.enabled === true && slotsOf(plugin).includes('background') && activeBackgroundPlugin === plugin.name,
            serverRunning,
            serverError: proc?.lastError ?? null,
            serverCircuitOpen: proc?.circuitOpen ?? false,
            ...(dependencies.chatApi && Array.isArray(plugin.permissions) && plugin.permissions.includes('claude:query')
              ? { queryUsage: dependencies.chatApi.queryUsage(plugin.name) }
              : {}),
          };
        }),
        host: {
          version: dependencies.getHostVersion?.() ?? '0.0.0',
          apiVersion: PLUGIN_API_VERSION,
          capabilities: [...HOST_CAPABILITIES],
          activeBackgroundPlugin,
        },
      };
    },

    getManifest(pluginName: string) {
      validatePluginName(pluginName);
      const plugin = dependencies.scanPlugins().find((candidate) => candidate.name === pluginName);
      if (!plugin) throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
      return plugin;
    },

    resolveAsset(pluginName: string, assetPath: string) {
      validatePluginName(pluginName);
      if (!assetPath) throw new AppError('No asset path specified', { code: 'PLUGIN_ASSET_REQUIRED', statusCode: 400 });
      const resolvedPath = dependencies.resolveAsset(pluginName, assetPath);
      if (!resolvedPath || !dependencies.assetIsFile(resolvedPath)) {
        throw new AppError('Asset not found', { code: 'PLUGIN_ASSET_NOT_FOUND', statusCode: 404 });
      }
      return { path: resolvedPath, contentType: dependencies.contentType(resolvedPath) };
    },

    async setEnabled(pluginName: string, enabled: unknown, options: { takeoverBackground?: boolean } = {}) {
      validatePluginName(pluginName);
      if (typeof enabled !== 'boolean') {
        throw new AppError('"enabled" must be a boolean', { code: 'INVALID_PLUGIN_ENABLED', statusCode: 400 });
      }
      const plugins = dependencies.scanPlugins();
      const plugin = plugins.find((candidate) => candidate.name === pluginName);
      if (!plugin) throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });

      if (enabled && plugin.compatible === false) {
        throw new AppError(plugin.incompatibilityReason || 'Plugin is incompatible with this ClaudeWeb version', {
          code: 'PLUGIN_INCOMPATIBLE',
          statusCode: 422,
        });
      }

      const config = dependencies.readConfig();
      const hostConfig = ensureHostSection(config);
      const slots = slotsOf(plugin);

      if (enabled && slots.includes('background')) {
        const currentOwner = findActiveBackgroundOwner(plugins, config);
        if (currentOwner && currentOwner !== pluginName) {
          if (options.takeoverBackground !== true) {
            throw new AppError(`Background slot is currently active for "${currentOwner}"`, {
              code: 'BACKGROUND_SLOT_OCCUPIED',
              statusCode: 409,
              details: { activePlugin: currentOwner },
            });
          }
          dependencies.clearPublicAppearance?.(currentOwner);
          hostConfig.activeBackgroundPlugin = pluginName;
        } else {
          hostConfig.activeBackgroundPlugin = pluginName;
        }
      }

      if (enabled && slots.includes('overlay') && !hostConfig.overlayOrder!.includes(pluginName)) {
        hostConfig.overlayOrder!.push(pluginName);
      }

      if (!enabled) {
        if (hostConfig.activeBackgroundPlugin === pluginName) {
          hostConfig.activeBackgroundPlugin = null;
        }
        dependencies.revokeMediaTickets?.(pluginName);
        dependencies.clearPublicAppearance?.(pluginName);
      }

      config[pluginName] = { ...readEntry(config, pluginName), enabled };
      dependencies.saveConfig(config);

      if (enabled) {
        dependencies.resetCircuit?.(pluginName);
      }
      if (plugin.server && enabled) await startServerIfAvailable(plugin);
      if (plugin.server && !enabled && dependencies.isServerRunning(pluginName)) {
        await dependencies.stopServer(pluginName);
      }
      return {
        success: true,
        name: pluginName,
        enabled,
        activeBackgroundPlugin: hostConfig.activeBackgroundPlugin ?? null,
      };
    },

    setActiveBackground(pluginName: unknown) {
      if (pluginName !== null && typeof pluginName !== 'string') {
        throw new AppError('"name" must be a plugin name or null', { code: 'INVALID_PLUGIN_NAME', statusCode: 400 });
      }
      const plugins = dependencies.scanPlugins();
      const config = dependencies.readConfig();
      const hostConfig = ensureHostSection(config);
      const previous = hostConfig.activeBackgroundPlugin ?? null;

      if (pluginName === null) {
        hostConfig.activeBackgroundPlugin = null;
        if (previous) dependencies.clearPublicAppearance?.(previous);
        dependencies.saveConfig(config);
        return { success: true, activeBackgroundPlugin: null };
      }

      validatePluginName(pluginName);
      const plugin = plugins.find((candidate) => candidate.name === pluginName);
      if (!plugin) throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
      if (!slotsOf(plugin).includes('background')) {
        throw new AppError('Plugin does not declare the background slot', {
          code: 'INVALID_PLUGIN_SLOT',
          statusCode: 400,
        });
      }
      if (!plugin.enabled) {
        throw new AppError('Enable the plugin before activating its background slot', {
          code: 'PLUGIN_DISABLED',
          statusCode: 409,
        });
      }
      if (previous && previous !== pluginName) {
        dependencies.clearPublicAppearance?.(previous);
      }
      hostConfig.activeBackgroundPlugin = pluginName;
      dependencies.saveConfig(config);
      return { success: true, activeBackgroundPlugin: pluginName };
    },

    async install(urlInput: unknown, options: { directory?: unknown } = {}) {
      const url = typeof urlInput === 'string' ? urlInput.trim() : '';
      if (!/^(?:https:\/\/|git@|ssh:\/\/|git\+(?:https|ssh):\/\/|npm:)/.test(url)) {
        throw new AppError('Enter a Git repository URL (https:// or git@) or npm:<package>', { code: 'INVALID_PLUGIN_URL', statusCode: 400 });
      }
      const directory = typeof options.directory === 'string' && options.directory ? options.directory : null;
      const plugin = normalizePluginManifest(await dependencies.install(url, directory ? { directory } : undefined));
      await afterInstall(plugin);
      return installResult(plugin);
    },

    /** Installs an uploaded `.tgz` (the body of the request). */
    async installArchive(buffer: Buffer, filename: unknown) {
      if (!buffer.length) throw new AppError('The upload is empty', { code: 'INVALID_PLUGIN_SOURCE', statusCode: 400 });
      const plugin = normalizePluginManifest(await dependencies.install('archive', {
        upload: buffer,
        filename: typeof filename === 'string' ? filename : null,
      }));
      await afterInstall(plugin);
      return installResult(plugin);
    },

    /** Step 1 of an install from a URL or `npm:` spec: fetch and describe, run nothing. */
    async reviewInstall(urlInput: unknown, options: { directory?: unknown; language?: unknown } = {}) {
      const url = typeof urlInput === 'string' ? urlInput.trim() : '';
      if (!/^(?:https:\/\/|git@|ssh:\/\/|git\+(?:https|ssh):\/\/|npm:)/.test(url)) {
        throw new AppError('Enter a Git repository URL (https:// or git@) or npm:<package>', { code: 'INVALID_PLUGIN_URL', statusCode: 400 });
      }
      const directory = typeof options.directory === 'string' && options.directory ? options.directory : null;
      return withDependencyOffers(await requireReview().review(url, { directory, language: languageOf(options.language) }));
    },

    /** Step 1 of an install from an uploaded `.tgz`. */
    async reviewArchive(buffer: Buffer, filename: unknown, language?: unknown) {
      if (!buffer.length) throw new AppError('The upload is empty', { code: 'INVALID_PLUGIN_SOURCE', statusCode: 400 });
      return withDependencyOffers(await requireReview().review('archive', {
        upload: buffer,
        filename: typeof filename === 'string' ? filename : null,
        language: languageOf(language),
      }));
    },

    /** Step 1 of an install from an index entry (updates of installed plugins use installFromIndex). */
    async reviewFromIndex(nameInput: unknown, indexUrl: unknown, language?: unknown) {
      const name = typeof nameInput === 'string' ? nameInput : '';
      validatePluginName(name);
      const { entry } = await requireIndex().find(name, typeof indexUrl === 'string' && indexUrl ? indexUrl : undefined);
      if (dependencies.scanPlugins().some((plugin) => plugin.name === name)) {
        throw new AppError(`"${name}" is already installed`, { code: 'PLUGIN_ALREADY_INSTALLED', statusCode: 409 });
      }
      const pinned = indexEntrySource(entry);
      const review = await requireReview().review(pinned.source, { ...pinned.options, language: languageOf(language) });
      if (review.plugin.name !== name) {
        await requireReview().discardReview(review.id);
        throw new AppError(`The index lists "${name}" but its source holds "${review.plugin.name}"`, { code: 'PLUGIN_INDEX_MISMATCH', statusCode: 422 });
      }
      reviewNotes.set(review.id, `Installed ${String(review.plugin.version)} from a plugin index (${pinned.source}${pinNote(entry)})`);
      return withDependencyOffers(review);
    },

    /** Step 2: the user agreed. Builds and installs, then grants the permissions they left checked. */
    async confirmInstall(reviewId: unknown, granted: unknown) {
      const id = typeof reviewId === 'string' ? reviewId : '';
      const note = reviewNotes.get(id);
      reviewNotes.delete(id);
      const plugin = normalizePluginManifest(await requireReview().installReviewed(id));
      // Reserved permissions (not available in this version) cannot be granted from the confirmation.
      const grants = Array.isArray(granted)
        ? granted.filter((item): item is string => typeof item === 'string' && PLUGIN_PERMISSIONS[item]?.available === true)
        : [];
      if (grants.length > 0 && dependencies.savePermissions) {
        const permissions = dependencies.savePermissions(plugin.name, grants);
        dependencies.logs?.append(plugin.name, 'host', `Permissions granted at install: [${permissions.granted.join(', ') || 'none'}]`);
      }
      if (note) dependencies.logs?.append(plugin.name, 'host', note);
      await afterInstall(plugin);
      return { ...installResult(plugin), reviewed: true };
    },

    async discardInstall(reviewId: unknown) {
      const id = typeof reviewId === 'string' ? reviewId : '';
      reviewNotes.delete(id);
      return { success: true, discarded: await requireReview().discardReview(id) };
    },

    async listIndex(refresh: unknown) {
      return requireIndex().list({ refresh: refresh === true || refresh === '1' || refresh === 'true' });
    },

    async addIndex(url: unknown) {
      return requireIndex().add(url);
    },

    removeIndex(url: unknown) {
      return requireIndex().remove(url);
    },

    /** Installs (or, when a newer version is listed, updates) a plugin from an index entry. */
    async installFromIndex(nameInput: unknown, indexUrl: unknown) {
      const name = typeof nameInput === 'string' ? nameInput : '';
      validatePluginName(name);
      const { entry } = await requireIndex().find(name, typeof indexUrl === 'string' && indexUrl ? indexUrl : undefined);
      const installed = dependencies.scanPlugins().find((plugin) => plugin.name === name);
      const pinned = indexEntrySource(entry);
      if (!installed) {
        const plugin = normalizePluginManifest(await dependencies.install(pinned.source, pinned.options));
        await afterInstall(plugin);
        dependencies.logs?.append(name, 'host', `Installed ${entry.version} from a plugin index (${pinned.source}${pinNote(entry)})`);
        return { ...installResult(plugin), updated: false };
      }
      if (!dependencies.replace) {
        throw new AppError('Updating from an index is unavailable', { code: 'PLUGIN_INDEX_UNAVAILABLE', statusCode: 503 });
      }
      const wasRunning = dependencies.isServerRunning(name);
      dependencies.revokeMediaTickets?.(name);
      if (wasRunning) await dependencies.stopServer(name);
      let replaced: unknown;
      try {
        replaced = await dependencies.replace(name, pinned.source, pinned.options);
      } catch (error) {
        if (wasRunning) await startServerIfAvailable(installed);
        throw error;
      }
      const plugin = normalizePluginManifest(replaced);
      dependencies.resetCircuit?.(name);
      if (wasRunning) await startServerIfAvailable(plugin);
      dependencies.logs?.append(name, 'host', `Updated to ${entry.version} from a plugin index (${pinned.source}${pinNote(entry)})`);
      return { ...installResult(plugin), updated: true };
    },

    getConfig(pluginName: string) {
      findPlugin(pluginName);
      return requireConfig().getPublic(pluginName);
    },

    setConfig(pluginName: string, values: unknown) {
      findPlugin(pluginName);
      const result = requireConfig().update(pluginName, values);
      dependencies.logs?.append(pluginName, 'host', `Settings changed (${Object.keys(values as Record<string, unknown>).join(', ')})`);
      return result;
    },

    /** Developer mode: registers a directory on this server as a live-reloading plugin. */
    async registerDev(directory: unknown) {
      if (!dependencies.registerDev) {
        throw new AppError('Developer mode is unavailable', { code: 'DEV_MODE_UNAVAILABLE', statusCode: 503 });
      }
      const plugin = normalizePluginManifest(dependencies.registerDev(directory));
      dependencies.logs?.append(plugin.name, 'host', `Registered for development from ${String(plugin.devPath ?? directory)}`);
      await afterInstall(plugin);
      return { success: true, plugin };
    },

    /** Applies a development change: restarts the backend when needed, then tells browsers to reload. */
    async reloadDev(pluginName: string, scopes: DevReloadScope[], files: string[]) {
      const plugin = dependencies.scanPlugins().find((candidate) => candidate.name === pluginName);
      if (!plugin?.dev) return;
      dependencies.logs?.append(pluginName, 'host', `Files changed (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}): reloading ${scopes.join(' + ')}`);
      if (plugin.enabled && plugin.server && (scopes.includes('server') || scopes.includes('manifest'))) {
        dependencies.revokeMediaTickets?.(pluginName);
        dependencies.resetCircuit?.(pluginName);
        if (dependencies.isServerRunning(pluginName)) await dependencies.stopServer(pluginName);
        await startServerIfAvailable(plugin);
      }
      dependencies.broadcast?.({ event: 'dev_reload', pluginName, scopes, files });
    },

    setPermissions(pluginName: string, granted: unknown) {
      findPlugin(pluginName);
      if (!dependencies.savePermissions) {
        throw new AppError('Plugin permissions are unavailable', { code: 'PLUGIN_PERMISSIONS_UNAVAILABLE', statusCode: 503 });
      }
      const permissions = dependencies.savePermissions(pluginName, granted);
      dependencies.logs?.append(
        pluginName,
        'host',
        `Permissions updated: granted [${permissions.granted.join(', ') || 'none'}]${permissions.pending.length ? `, not granted [${permissions.pending.join(', ')}]` : ''}`,
      );
      dependencies.broadcast?.({ event: 'permissions_changed', pluginName });
      return { success: true, name: pluginName, permissions };
    },

    /** Hides or shows a plugin's views and rebinds or turns off its shortcuts. */
    setContributionPreferences(pluginName: string, update: unknown) {
      findPlugin(pluginName);
      if (!dependencies.saveContributionPreferences) {
        throw new AppError('Plugin contribution settings are unavailable', { code: 'PLUGIN_CONTRIBUTIONS_UNAVAILABLE', statusCode: 503 });
      }
      const preferences = dependencies.saveContributionPreferences(pluginName, update);
      const systemPrompt = (update as { systemPrompt?: unknown } | null)?.systemPrompt;
      if (typeof systemPrompt === 'boolean') {
        dependencies.logs?.append(pluginName, 'host', systemPrompt
          ? 'System prompt text turned on (from the next message)'
          : 'System prompt text turned off (from the next message)');
      }
      return { success: true, name: pluginName, ...preferences };
    },

    /** What the host API lets a plugin backend do, read fresh on every request. */
    getPluginAccess(pluginName: string) {
      const plugin = dependencies.scanPlugins().find((candidate) => candidate.name === pluginName);
      if (!plugin) return null;
      return {
        enabled: plugin.enabled === true && plugin.compatible !== false,
        declared: plugin.permissions ?? [],
        granted: plugin.grantedPermissions ?? [],
        pending: plugin.pendingPermissions ?? [],
      };
    },

    storageList(pluginName: string) {
      requireGranted(pluginName, 'storage:server');
      return requireStorage().list(pluginName);
    },

    storageGet(pluginName: string, key: unknown) {
      requireGranted(pluginName, 'storage:server');
      return requireStorage().get(pluginName, key);
    },

    storageSet(pluginName: string, key: unknown, value: unknown, ifRevision?: unknown) {
      requireGranted(pluginName, 'storage:server');
      return requireStorage().set(pluginName, key, value, { ifRevision });
    },

    storageDelete(pluginName: string, key: unknown, ifRevision?: unknown) {
      requireGranted(pluginName, 'storage:server');
      return requireStorage().delete(pluginName, key, { ifRevision });
    },

    listSessions(pluginName: string, query: Record<string, unknown>) {
      requireGranted(pluginName, 'sessions:read');
      return requireChatApi().listSessions(query);
    },

    getSession(pluginName: string, sessionId: unknown) {
      requireGranted(pluginName, 'sessions:read');
      return requireChatApi().getSession(sessionId);
    },

    getSessionMessages(pluginName: string, sessionId: unknown, query: Record<string, unknown>) {
      requireGranted(pluginName, 'chat:read');
      return requireChatApi().getMessages(sessionId, query);
    },

    sendChatMessage(pluginName: string, body: Record<string, unknown>) {
      requireGranted(pluginName, 'chat:write');
      return requireChatApi().send(pluginName, body);
    },

    createChat(pluginName: string, body: Record<string, unknown>) {
      requireGranted(pluginName, 'chat:write');
      return requireChatApi().create(pluginName, body);
    },

    abortChat(pluginName: string, sessionId: unknown) {
      requireGranted(pluginName, 'chat:write');
      return requireChatApi().abort(pluginName, sessionId);
    },

    sendNotification(pluginName: string, body: unknown) {
      requireGranted(pluginName, 'notifications');
      if (!dependencies.notifications) {
        throw new AppError('Notifications are not available', { code: 'PLUGIN_NOTIFICATIONS_UNAVAILABLE', statusCode: 503 });
      }
      return dependencies.notifications.send(pluginName, body);
    },

    /** The chat API, once the plugin holds `claude:query` (the route streams the reply itself). */
    claudeQueryApi(pluginName: string): PluginChatApi {
      requireGranted(pluginName, 'claude:query');
      return requireChatApi();
    },

    /** Stored agent events after `since`, as this plugin may see them. */
    replayEvents(pluginName: string, since: unknown) {
      const plugin = findPlugin(pluginName);
      if (!plugin.enabled) throw new AppError('Plugin is disabled', { code: 'PLUGIN_DISABLED', statusCode: 403 });
      if (!dependencies.events) throw new AppError('Plugin events are unavailable', { code: 'PLUGIN_EVENTS_UNAVAILABLE', statusCode: 503 });
      const replay = dependencies.events.replay(since ?? 0);
      const granted = plugin.grantedPermissions ?? [];
      return { ...replay, events: replay.events.map((event) => eventForPlugin(event, granted)).filter(Boolean) };
    },

    getLogs(pluginName: string, sinceInput?: unknown) {
      findPlugin(pluginName);
      const since = Number(sinceInput);
      return { entries: dependencies.logs?.list(pluginName, Number.isFinite(since) && since > 0 ? since : 0) ?? [] };
    },

    clearLogs(pluginName: string) {
      findPlugin(pluginName);
      dependencies.logs?.clear(pluginName);
      return { success: true };
    },

    /** Frontend failures (load, activate, mount) reported by the browser so they appear next to backend output. */
    reportClientLog(pluginName: string, input: unknown) {
      findPlugin(pluginName);
      const body = (input && typeof input === 'object' ? input : {}) as { level?: unknown; message?: unknown };
      const message = typeof body.message === 'string' ? body.message.trim().slice(0, 4000) : '';
      if (!message) {
        throw new AppError('"message" is required', { code: 'INVALID_PLUGIN_LOG', statusCode: 400 });
      }
      const level = CLIENT_LOG_LEVELS.has(body.level as PluginLogLevel) ? body.level as PluginLogLevel : 'error';
      dependencies.logs?.append(pluginName, 'client', message, level);
      return { success: true };
    },

    async update(pluginName: string) {
      validatePluginName(pluginName);
      const wasRunning = dependencies.isServerRunning(pluginName);
      dependencies.revokeMediaTickets?.(pluginName);
      if (wasRunning) await dependencies.stopServer(pluginName);
      let updatedManifest: unknown;
      try {
        updatedManifest = await dependencies.update(pluginName);
      } catch (error) {
        // A failed update must not leave the plugin's server stopped. It is
        // restarted from the untouched previous version on disk.
        if (wasRunning) {
          const previousPlugin = dependencies.scanPlugins().find((candidate) => candidate.name === pluginName);
          if (previousPlugin) await startServerIfAvailable(previousPlugin);
        }
        throw error;
      }
      const plugin = normalizePluginManifest(updatedManifest);
      dependencies.resetCircuit?.(pluginName);
      if (wasRunning) await startServerIfAvailable(plugin);
      // As scanned, so the page sees permissions the new version added (pendingPermissions).
      const scanned = dependencies.scanPlugins().find((candidate) => candidate.name === pluginName);
      if (scanned?.pendingPermissions?.length) {
        dependencies.logs?.append(pluginName, 'host', `Updated; waiting for approval: [${scanned.pendingPermissions.join(', ')}]`);
      }
      return { success: true, plugin: scanned ?? plugin };
    },

    async restart(pluginName: string) {
      validatePluginName(pluginName);
      const plugin = this.getManifest(pluginName);
      if (!plugin.server) {
        throw new AppError('Plugin has no backend server', { code: 'PLUGIN_SERVER_UNAVAILABLE', statusCode: 400 });
      }
      if (!plugin.enabled) {
        throw new AppError('Plugin is disabled', { code: 'PLUGIN_DISABLED', statusCode: 409 });
      }
      dependencies.revokeMediaTickets?.(pluginName);
      dependencies.resetCircuit?.(pluginName);
      if (dependencies.isServerRunning(pluginName)) {
        await dependencies.stopServer(pluginName);
      }
      await startServerIfAvailable(plugin);
      return { success: true, running: dependencies.isServerRunning(pluginName) };
    },

    async prepareRpc(pluginName: string) {
      validatePluginName(pluginName);
      let port = dependencies.getServerPort(pluginName);
      if (!port) {
        const plugin = this.getManifest(pluginName);
        if (!plugin.server) throw new AppError('Plugin server is not running', { code: 'PLUGIN_SERVER_UNAVAILABLE', statusCode: 503 });
        if (plugin.compatible === false) throw new AppError('Plugin is incompatible with this ClaudeWeb host', { code: 'PLUGIN_INCOMPATIBLE', statusCode: 422 });
        if (!plugin.enabled) throw new AppError('Plugin is disabled', { code: 'PLUGIN_DISABLED', statusCode: 503 });
        // Bundled plugins live outside the user's plugin directory. Resolve the same
        // discovered installation used at boot, including after a subprocess exits.
        const pluginDirectory = dependencies.getPluginDirectory(pluginName);
        if (!pluginDirectory) throw new AppError('Plugin directory is unavailable', { code: 'PLUGIN_DIRECTORY_UNAVAILABLE', statusCode: 503 });
        port = await dependencies.startServer(pluginName, pluginDirectory, plugin.server);
      }
      const secrets = readEntry(dependencies.readConfig(), pluginName).secrets ?? {};
      return { port, secrets };
    },

    async createMediaTicket(pluginName: string, pathInput: unknown, sessionId: string, ttlMs?: unknown) {
      validatePluginName(pluginName);
      if (!dependencies.createMediaTicket) {
        throw new AppError('Media tickets are unavailable', { code: 'MEDIA_TICKET_UNAVAILABLE', statusCode: 503 });
      }
      // Ensure the plugin exists, is enabled, and has a backend server ready.
      await this.prepareRpc(pluginName);
      return dependencies.createMediaTicket({ pluginName, path: pathInput, sessionId, ttlMs });
    },

    async prepareMediaRequest(pluginName: string, ticketId: string) {
      validatePluginName(pluginName);
      if (!dependencies.resolveMediaTicket) {
        throw new AppError('Media tickets are unavailable', { code: 'MEDIA_TICKET_UNAVAILABLE', statusCode: 503 });
      }
      const ticket = dependencies.resolveMediaTicket(pluginName, ticketId);
      if (!ticket) {
        throw new AppError('Media ticket expired or invalid', { code: 'MEDIA_TICKET_INVALID', statusCode: 401 });
      }
      const { port, secrets } = await this.prepareRpc(pluginName);
      return { port, secrets, normalizedPath: ticket.normalizedPath };
    },

    storePublicAppearanceMedia(pluginName: string, buffer: Buffer) {
      requirePublicAppearancePlugin(pluginName);
      if (!dependencies.storePublicAppearanceMedia) {
        throw new AppError('Public appearance service unavailable', { code: 'PUBLIC_APPEARANCE_UNAVAILABLE', statusCode: 503 });
      }
      return dependencies.storePublicAppearanceMedia(buffer);
    },

    publishPublicAppearance(pluginName: string, payload: unknown) {
      requirePublicAppearancePlugin(pluginName);
      if (!dependencies.publishPublicAppearance) {
        throw new AppError('Public appearance service unavailable', { code: 'PUBLIC_APPEARANCE_UNAVAILABLE', statusCode: 503 });
      }
      const appearance = dependencies.publishPublicAppearance(pluginName, payload);
      return { success: true, appearance };
    },

    clearPublicAppearance(pluginName: string) {
      validatePluginName(pluginName);
      dependencies.clearPublicAppearance?.(pluginName);
      return { success: true };
    },

    async prepareUsageDashboard() {
      const directory = dependencies.getBundledUsageDirectory?.();
      if (!directory) return this.prepareRpc('claude-usage');
      // Older user-installed versions can shadow the bundled plugin and lack
      // /dashboard. Local history must use the implementation shipped with the UI.
      const sharedPort = dependencies.getPluginDirectory('claude-usage') === directory
        ? dependencies.getServerPort('claude-usage') : undefined;
      // Not a valid installable plugin name: users cannot shadow this internal worker.
      const worker = '@claudeweb/local-history';
      const port = sharedPort || dependencies.getServerPort(worker)
        || await dependencies.startServer(worker, directory, 'dist/server.js');
      return { port, secrets: {} };
    },

    /**
     * Removes a plugin. When enabled plugins depend on it, refuses with
     * `409 PLUGIN_REQUIRED` (listing them in `details.dependents`) unless `force`.
     */
    async uninstall(pluginName: string, options?: { removeData?: boolean; force?: boolean }) {
      validatePluginName(pluginName);
      if (!options?.force) {
        const dependents = dependentsOf(pluginName);
        if (dependents.length > 0) {
          throw new AppError(
            `${dependents.map((plugin) => plugin.displayName).join(', ')} ${dependents.length === 1 ? 'depends' : 'depend'} on this plugin`,
            { code: 'PLUGIN_REQUIRED', statusCode: 409, details: { dependents } },
          );
        }
      }
      dependencies.revokeMediaTickets?.(pluginName);
      dependencies.clearPublicAppearance?.(pluginName);
      if (dependencies.isServerRunning(pluginName)) await dependencies.stopServer(pluginName);
      await dependencies.uninstall(pluginName, options);
      dependencies.logs?.clear(pluginName);
      dependencies.chatApi?.resetQueryUsage(pluginName);
      dependencies.onPluginsChanged?.();
      return { success: true, name: pluginName };
    },
  };
}
