import { api } from '@/shared/api';
import { getStoredAuthToken } from '@/shared/authToken';
import { executePluginCommand, registerPluginCommand } from '@/modules/plugins/contributions/commandRegistry';
import { loadPluginLocale, translatePlugin } from '@/modules/plugins/contributions/pluginI18n';
import { readThemeTokens, themeTokensCss } from '@/modules/plugins/contributions/pluginThemes';
import {
  getService,
  onServiceAvailable,
  onServiceUnavailable,
  provideService,
  whenServiceAvailable,
} from '@/modules/plugins/contributions/serviceRegistry';
import {
  agentEventForPlugin,
  createPluginAgentMembers,
  isPluginAgentEvent,
  PLUGIN_AGENT_EVENT_TYPES,
} from '@/modules/plugins/pluginAgentApi';
import {
  clearAllRuntimePluginFonts,
  clearRuntimePluginFonts,
  registerRuntimePluginFont,
  unloadAllPluginFontFaces,
  unloadPluginFontFaces,
  unregisterRuntimePluginFont,
} from '@/modules/plugins/pluginFonts';
import type {
  ClaudeWebPluginModule,
  Plugin,
  PluginAgentEvent,
  PluginAgentRunSnapshot,
  PluginAgentRunState,
  PluginAnyEvent,
  PluginConfigChange,
  PluginHostApi,
  PluginPublicConfig,
  PluginHostContext,
  PluginHostInfo,
  PluginServerStorageChange,
  PluginServerStorageEntry,
  PluginServerStorageListing,
  PluginSlot,
  PluginWallpaperSurfaceVars,
  PublicAppearanceState,
  ServerEvent,
} from '@/shared/types';

export const DEFAULT_HOST_INFO: PluginHostInfo = {
  version: '2.4.0',
  apiVersion: 3,
  capabilities: [
    'slots:tab',
    'slots:background',
    'slots:overlay',
    'slots:settings',
    'media-ticket',
    'rpc-raw-stream',
    'agent-events-v1',
    'public-appearance-v1',
    'style-manager',
    'surface-wallpaper-vars',
    'fonts-v1',
    'host-api-v1',
    'storage-server-v1',
    'permissions-enforced-v1',
    'plugin-logs-v1',
    'dev-mode-v1',
    'slots:inspector.section',
    'slots:sidebar.section',
    'slots:sidebar.session.action',
    'slots:header.action',
    'slots:composer.action',
    'slots:composer.dock',
    'slots:message.action',
    'slots:tool.view',
    'slots:markdown.fence',
    'slots:settings.section',
    'commands-v1',
    'keybindings-v1',
    'i18n-v1',
    'themes-v1',
    'shared-react-18',
    'shared-ui-v2',
    'agent-events-v2',
    'sessions-v1',
    'chat-api-v1',
    'claude-query-v1',
    'claude-plugin-v1',
    'claude-plugin-scope-v1',
    'agent-hooks-v1',
    'agent-tools-v1',
    'config-schema-v1',
    'services-v1',
    'notifications-v1',
    'cron-events-v1',
    'composer-api-v1',
  ],
  activeBackgroundPlugin: null,
};

/** Permissions the server enforces; anything else a manifest declares is informational. Keep in sync with server/modules/plugins/plugin-contract.ts. */
export const ENFORCED_PLUGIN_PERMISSIONS: ReadonlyArray<{
  name: string;
  risk: 'low' | 'medium' | 'high';
  available: boolean;
}> = [
  { name: 'storage:server', risk: 'low', available: true },
  { name: 'notifications', risk: 'low', available: true },
  { name: 'sessions:read', risk: 'medium', available: true },
  { name: 'chat:read', risk: 'high', available: true },
  { name: 'chat:write', risk: 'high', available: true },
  { name: 'claude:query', risk: 'high', available: true },
  { name: 'claude:plugin', risk: 'high', available: true },
  { name: 'agent:hooks', risk: 'high', available: true },
  { name: 'agent:tools', risk: 'high', available: true },
];

const ENFORCED_PERMISSION_NAMES = new Set(ENFORCED_PLUGIN_PERMISSIONS.map((permission) => permission.name));

export function isEnforcedPluginPermission(name: string): boolean {
  return ENFORCED_PERMISSION_NAMES.has(name);
}

/** Declared / granted / pending view of a plugin's permissions as listed by the server. */
export function getPluginPermissionState(plugin: Pick<Plugin, 'permissions' | 'grantedPermissions' | 'pendingPermissions'>) {
  const declared = Array.isArray(plugin.permissions) ? [...new Set(plugin.permissions)] : [];
  const granted = Array.isArray(plugin.grantedPermissions)
    ? plugin.grantedPermissions.filter((name) => declared.includes(name))
    : [];
  const pending = Array.isArray(plugin.pendingPermissions)
    ? plugin.pendingPermissions.filter((name) => declared.includes(name) && !granted.includes(name))
    : declared.filter((name) => isEnforcedPluginPermission(name) && !granted.includes(name));
  return { declared, granted, pending };
}

type ConfigChangeListener = (change: PluginConfigChange) => void;
const configChangeListeners = new Map<string, Set<ConfigChangeListener>>();

/** Delivers a `config_changed` frame to the plugin whose settings changed. */
export function dispatchPluginConfigChange(pluginName: string, change: PluginConfigChange): void {
  for (const listener of [...(configChangeListeners.get(pluginName) ?? [])]) {
    try { listener(change); } catch { /* isolate plugin listener errors */ }
  }
}

function subscribeConfigChange(pluginName: string, listener: ConfigChangeListener, signal: AbortSignal): () => void {
  if (signal.aborted) return () => {};
  let bucket = configChangeListeners.get(pluginName);
  if (!bucket) {
    bucket = new Set();
    configChangeListeners.set(pluginName, bucket);
  }
  bucket.add(listener);
  const unsubscribe = () => {
    const current = configChangeListeners.get(pluginName);
    current?.delete(listener);
    if (current && current.size === 0) configChangeListeners.delete(pluginName);
    signal.removeEventListener('abort', unsubscribe);
  };
  signal.addEventListener('abort', unsubscribe, { once: true });
  return unsubscribe;
}

/** Settings changes of one plugin, for host UI (the settings form); returns the unsubscribe function. */
export function onPluginConfigChange(pluginName: string, listener: ConfigChangeListener): () => void {
  const controller = new AbortController();
  subscribeConfigChange(pluginName, listener, controller.signal);
  return () => controller.abort();
}

type StorageChangeListener = (change: PluginServerStorageChange) => void;
const storageChangeListeners = new Map<string, Set<StorageChangeListener>>();

/** Delivers a `storage_changed` frame to the plugin that owns the key, and only to that plugin. */
export function dispatchPluginStorageChange(pluginName: string, change: PluginServerStorageChange): void {
  const bucket = storageChangeListeners.get(pluginName);
  if (!bucket) return;
  for (const listener of [...bucket]) {
    try { listener(change); } catch { /* isolate plugin listener errors */ }
  }
}

/** Handles `plugin_host` frames: server storage and settings changes, development reloads and permission changes. Returns true when the frame was a plugin_host frame. */
export function handlePluginHostFrame(
  frame: ServerEvent,
  actions: {
    refreshPlugins: () => Promise<void>;
    reloadPlugin: (name: string) => void;
    notify?: (pluginName: string, files: string[]) => void;
  },
): boolean {
  if (frame.kind !== 'plugin_host' && frame.type !== 'plugin_host') return false;
  const pluginName = typeof frame.pluginName === 'string' ? frame.pluginName : '';
  if (!pluginName) return true;
  if (frame.event === 'storage_changed') {
    if (typeof frame.key === 'string') {
      dispatchPluginStorageChange(pluginName, {
        key: frame.key,
        revision: typeof frame.revision === 'number' ? frame.revision : 0,
        deleted: frame.deleted === true,
      });
    }
    return true;
  }
  if (frame.event === 'config_changed') {
    dispatchPluginConfigChange(pluginName, {
      revision: typeof frame.revision === 'number' ? frame.revision : 0,
      keys: Array.isArray(frame.keys) ? frame.keys.filter((key): key is string => typeof key === 'string') : [],
    });
    return true;
  }
  if (frame.event === 'dev_reload' || frame.event === 'permissions_changed') {
    const files = Array.isArray(frame.files) ? frame.files.filter((file): file is string => typeof file === 'string') : [];
    // Read the new manifest / grants first so the reloaded instance sees them.
    void actions.refreshPlugins().catch(() => undefined).then(() => {
      actions.reloadPlugin(pluginName);
      if (frame.event === 'dev_reload') actions.notify?.(pluginName, files);
    });
  }
  return true;
}

function subscribeStorageChange(pluginName: string, listener: StorageChangeListener, signal: AbortSignal): () => void {
  if (signal.aborted) return () => {};
  let bucket = storageChangeListeners.get(pluginName);
  if (!bucket) {
    bucket = new Set();
    storageChangeListeners.set(pluginName, bucket);
  }
  bucket.add(listener);
  const unsubscribe = () => {
    const current = storageChangeListeners.get(pluginName);
    current?.delete(listener);
    if (current && current.size === 0) storageChangeListeners.delete(pluginName);
    signal.removeEventListener('abort', unsubscribe);
  };
  signal.addEventListener('abort', unsubscribe, { once: true });
  return unsubscribe;
}

/** Reads a host JSON response, turning `{ error: { code, message, details } }` into a thrown Error. */
async function readHostResponse<T>(res: Response, label: string): Promise<T> {
  let body: any = null;
  try {
    body = await res.json();
  } catch { /* empty or non-JSON body */ }
  if (!res.ok) {
    const message = typeof body?.error === 'string'
      ? body.error
      : typeof body?.error?.message === 'string'
        ? body.error.message
        : `${label} failed (HTTP ${res.status})`;
    throw Object.assign(new Error(message), {
      status: res.status,
      ...(typeof body?.error?.code === 'string' ? { code: body.error.code } : {}),
      ...(body?.error?.details !== undefined ? { details: body.error.details } : {}),
    });
  }
  return body as T;
}

const SAFE_MODE_STORAGE_KEY = 'claudeweb:plugin-safe-mode';
const THEME_OVERRIDE_STYLE_ID = '__theme-override';
const CRASH_GUARD_STORAGE_KEY = 'claudeweb:plugin-boot-guard';
const PLUGIN_STORAGE_PREFIX = 'cw-plugin:';

/** Returns the normalized slots list for a plugin (returns `[]` for pure font-pack plugins without UI slots). */
export function getPluginSlots(plugin: Pick<Plugin, 'slot' | 'slots' | 'fonts'>): PluginSlot[] {
  if (Array.isArray(plugin.slots)) {
    if (plugin.slots.length > 0) return plugin.slots;
    if ((Array.isArray(plugin.fonts) && plugin.fonts.length > 0) || plugin.slot === null) {
      return [];
    }
  }
  if (plugin.slot === null) return [];
  if (!plugin.slot && Array.isArray(plugin.fonts) && plugin.fonts.length > 0) return [];
  return [plugin.slot || 'tab'];
}

/** Detects whether Safe Mode was requested via `?safe-plugins=1`, `#safe-plugins`, or sessionStorage. */
export function readPluginSafeMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('safe-plugins') === '1' || window.location.hash === '#safe-plugins') {
      sessionStorage.setItem(SAFE_MODE_STORAGE_KEY, '1');
      return true;
    }
    return sessionStorage.getItem(SAFE_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearPluginSafeMode(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(SAFE_MODE_STORAGE_KEY);
    const url = new URL(window.location.href);
    if (url.searchParams.has('safe-plugins') || url.hash === '#safe-plugins') {
      url.searchParams.delete('safe-plugins');
      if (url.hash === '#safe-plugins') url.hash = '';
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
  } catch { /* ignore */ }
}

/**
 * Boot Crash Guard: records which plugins were initializing when an uncaught crash happened,
 * so a reloading browser automatically skips a crashing plugin instead of locking out Settings.
 */
export function readBootBlockedPlugins(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = JSON.parse(sessionStorage.getItem(CRASH_GUARD_STORAGE_KEY) || '{}') as {
      inFlight?: string[];
      blocked?: string[];
    };
    const nextBlocked = new Set<string>(Array.isArray(raw.blocked) ? raw.blocked : []);
    if (Array.isArray(raw.inFlight) && raw.inFlight.length > 0) {
      for (const name of raw.inFlight) nextBlocked.add(name);
      sessionStorage.setItem(CRASH_GUARD_STORAGE_KEY, JSON.stringify({
        inFlight: [],
        blocked: [...nextBlocked],
      }));
    }
    return nextBlocked;
  } catch {
    return new Set();
  }
}

export function markPluginBootInFlight(pluginName: string, active: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = JSON.parse(sessionStorage.getItem(CRASH_GUARD_STORAGE_KEY) || '{}') as {
      inFlight?: string[];
      blocked?: string[];
    };
    const inFlight = new Set<string>(Array.isArray(raw.inFlight) ? raw.inFlight : []);
    if (active) inFlight.add(pluginName);
    else inFlight.delete(pluginName);
    sessionStorage.setItem(CRASH_GUARD_STORAGE_KEY, JSON.stringify({
      inFlight: [...inFlight],
      blocked: Array.isArray(raw.blocked) ? raw.blocked : [],
    }));
  } catch { /* ignore */ }
}

export function clearBootBlockedPlugin(pluginName: string): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = JSON.parse(sessionStorage.getItem(CRASH_GUARD_STORAGE_KEY) || '{}') as {
      inFlight?: string[];
      blocked?: string[];
    };
    const blocked = (Array.isArray(raw.blocked) ? raw.blocked : []).filter((n) => n !== pluginName);
    sessionStorage.setItem(CRASH_GUARD_STORAGE_KEY, JSON.stringify({
      inFlight: Array.isArray(raw.inFlight) ? raw.inFlight : [],
      blocked,
    }));
  } catch { /* ignore */ }
}

/** Applies or clears the host wallpaper surface contract on `document.documentElement`. */
export function applyWallpaperSurfaceVars(vars: PluginWallpaperSurfaceVars | null): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!vars || vars.scope === 'none') {
    delete root.dataset.cwWallpaper;
    delete root.dataset.cwWallpaperTone;
    root.style.removeProperty('--cw-surface-opacity');
    root.style.removeProperty('--cw-glass-blur');
    return;
  }
  const opacity = Math.min(0.95, Math.max(0.06, Number.isFinite(vars.surfaceOpacity) ? vars.surfaceOpacity : 0.36));
  const blur = Math.min(40, Math.max(0, Number.isFinite(vars.glassBlurPx) ? vars.glassBlurPx : 20));
  const resolvedTone: 'dark' | 'light' =
    vars.tone === 'dark' || vars.tone === 'light'
      ? vars.tone
      : root.dataset.theme === 'dark' || root.classList.contains('dark')
        ? 'dark'
        : 'light';
  root.dataset.cwWallpaper = vars.scope;
  root.dataset.cwWallpaperTone = resolvedTone;
  root.style.setProperty('--cw-surface-opacity', String(opacity));
  root.style.setProperty('--cw-glass-blur', `${blur}px`);
}

/** Managed per-plugin `<style>` injection so disabling or uninstalling leaves zero residual rules. */
export function createPluginStyleManager(pluginName: string) {
  const elements = new Map<string, HTMLStyleElement>();

  function set(id: string, cssText: string): void {
    if (typeof document === 'undefined') return;
    const safeId = String(id || 'default').slice(0, 64);
    let el = elements.get(safeId);
    if (!el) {
      el = document.createElement('style');
      el.dataset.cwPlugin = pluginName;
      el.dataset.cwStyle = safeId;
      document.head.appendChild(el);
      elements.set(safeId, el);
    }
    el.textContent = String(cssText ?? '');
  }

  function remove(id: string): void {
    const safeId = String(id || 'default').slice(0, 64);
    const el = elements.get(safeId);
    if (el) {
      el.remove();
      elements.delete(safeId);
    }
  }

  function clearAll(): void {
    for (const el of elements.values()) {
      el.remove();
    }
    elements.clear();
  }

  return { set, remove, clearAll };
}

/** Removes any lingering style tags belonging to `pluginName` across DOM instances. */
export function purgePluginStyles(pluginName: string): void {
  if (typeof document === 'undefined') return;
  const nodes = document.querySelectorAll<HTMLStyleElement>('style[data-cw-plugin]');
  nodes.forEach((node) => {
    if (node.dataset.cwPlugin === pluginName) {
      node.remove();
    }
  });
}

/**
 * The i18n config keeps `<html dir>` in step with the display language. Reading it here, rather than importing
 * `@/modules/i18n`, keeps the i18n instance (a side effect of that barrel) out of every module that imports plugins.
 */
function readDocumentDirection(): 'ltr' | 'rtl' {
  return typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
}

/** Builds a complete PluginHostContext snapshot including reducedMotion and mobile viewport flags. */
export function buildPluginHostContext(params: {
  isDarkMode: boolean;
  themeMode: 'warm' | 'light' | 'dark' | 'system';
  locale: string;
  route?: PluginHostContext['route'];
  project?: PluginHostContext['project'];
  session?: PluginHostContext['session'];
}): PluginHostContext {
  const resolvedThemeMode: 'warm' | 'light' | 'dark' =
    params.themeMode === 'warm' ? 'warm' : params.isDarkMode ? 'dark' : 'light';
  const reducedMotion =
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const isMobile =
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 767px)').matches);
  const locale = params.locale || 'en';
  return {
    theme: params.isDarkMode ? 'dark' : 'light',
    themeMode: resolvedThemeMode,
    locale,
    dir: readDocumentDirection(),
    route: params.route ?? 'workspace',
    project: params.project ?? null,
    session: params.session ?? null,
    reducedMotion,
    isMobile,
  };
}

const moduleCache = new Map<string, Promise<ClaudeWebPluginModule>>();

/** Dynamically imports a plugin's ES module entry through authenticated fetch + temporary Blob URL. */
export async function importPluginModule(pluginName: string, entryFile: string): Promise<ClaudeWebPluginModule> {
  const res = await api.plugins.asset(pluginName, entryFile);
  if (!res.ok) {
    throw new Error(`Failed to fetch plugin (HTTP ${res.status})`);
  }
  const jsText = await res.text();
  const blob = new Blob([jsText], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    // @vite-ignore
    const mod = await import(/* @vite-ignore */ blobUrl);
    return mod as ClaudeWebPluginModule;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Loads a plugin module once per `(pluginName, entryFile, revision)` so `mountLayer`, `mountSettings`,
 * and `mount` share one live ES module instance for the same version (enabling instant local draft
 * preview between settings drawer and background layer without duplicate fetches).
 */
export function loadPluginModule(
  pluginName: string,
  entryFile: string,
  revision = 0,
): Promise<ClaudeWebPluginModule> {
  const key = `${pluginName}::${entryFile}::${revision}`;
  const existing = moduleCache.get(key);
  if (existing) return existing;
  const promise = importPluginModule(pluginName, entryFile).catch((err) => {
    moduleCache.delete(key);
    throw err;
  });
  moduleCache.set(key, promise);
  return promise;
}

/** Evicts cached ES module promises for a plugin (or all plugins when omitted). */
export function evictPluginModuleCache(pluginName?: string): void {
  if (!pluginName) {
    moduleCache.clear();
    return;
  }
  const prefix = `${pluginName}::`;
  for (const key of moduleCache.keys()) {
    if (key.startsWith(prefix)) {
      moduleCache.delete(key);
    }
  }
}

/** Semantic event bus translating raw WebSocket frames into stable, reconnect-reconcilable plugin events. */
export type PluginEventBus = {
  ingestServerEvent: (frame: ServerEvent, focusedSessionId: string | null) => void;
  /** Server agent events (`plugin_event` frames); every plugin gets the copy its grants allow. */
  ingestAgentEvent: (event: PluginAgentEvent) => void;
  setConnectionStatus: (status: 'connecting' | 'connected' | 'disconnected', reconnected?: boolean) => void;
  on: PluginHostApi['events']['on'];
  getSnapshot: PluginHostApi['events']['getSnapshot'];
  clear: () => void;
};

export function createPluginEventBus(): PluginEventBus {
  let seq = 0;
  let connection: 'connecting' | 'connected' | 'disconnected' = 'connecting';
  const activeRuns = new Map<string, PluginAgentRunSnapshot>();
  const listeners = new Map<PluginAnyEvent['type'], Set<(event: any) => void>>();

  function emit(event: PluginAnyEvent): void {
    const bucket = listeners.get(event.type);
    if (!bucket) return;
    for (const cb of bucket) {
      try { cb(event); } catch { /* isolate plugin listener errors */ }
    }
  }

  function ensureRun(sessionId: string, frame: ServerEvent, focusedSessionId: string | null): PluginAgentRunSnapshot {
    const existing = activeRuns.get(sessionId);
    const runId = typeof frame.runId === 'string' && frame.runId
      ? frame.runId
      : existing?.runId ?? `${sessionId}:${Date.now()}`;
    const turnId = typeof frame.turnId === 'string' && frame.turnId
      ? frame.turnId
      : existing?.turnId ?? runId;
    const next: PluginAgentRunSnapshot = {
      sessionId,
      turnId,
      runId,
      state: existing?.state ?? 'idle',
      toolName: existing?.toolName,
      isFocusedSession: Boolean(focusedSessionId && focusedSessionId === sessionId),
      updatedAt: Date.now(),
    };
    activeRuns.set(sessionId, next);
    return next;
  }

  function transitionState(
    sessionId: string,
    frame: ServerEvent,
    focusedSessionId: string | null,
    nextState: PluginAgentRunState,
    toolName?: string,
  ): PluginAgentRunSnapshot {
    const run = ensureRun(sessionId, frame, focusedSessionId);
    const changed = run.state !== nextState || run.toolName !== toolName;
    run.state = nextState;
    run.toolName = toolName;
    run.updatedAt = Date.now();
    if (changed) {
      seq += 1;
      emit({
        type: 'agent:state',
        seq,
        timestamp: run.updatedAt,
        sessionId: run.sessionId,
        turnId: run.turnId,
        runId: run.runId,
        state: nextState,
        ...(toolName ? { toolName } : {}),
        isFocusedSession: run.isFocusedSession,
      });
    }
    return run;
  }

  return {
    ingestAgentEvent(event: PluginAgentEvent) {
      emit(event);
    },

    ingestServerEvent(frame: ServerEvent, focusedSessionId: string | null) {
      const kind = typeof frame.kind === 'string' ? frame.kind : typeof frame.type === 'string' ? frame.type : '';

      if (kind === 'plugin_event') {
        if (isPluginAgentEvent(frame.event)) emit(frame.event);
        return;
      }
      const sid = typeof frame.sessionId === 'string' ? frame.sessionId : '';
      const now = Date.now();

      if (kind === 'websocket_reconnected') {
        connection = 'connected';
        seq += 1;
        emit({ type: 'connection:status', seq, timestamp: now, status: 'connected', reconnected: true });
        return;
      }

      if (kind === 'sudo_requests_changed') {
        seq += 1;
        emit({
          type: 'sudo:requested',
          seq,
          timestamp: now,
          active: true,
          ...(typeof frame.requestId === 'string' ? { requestId: frame.requestId } : {}),
        });
        return;
      }

      if (!sid) return;

      if (kind === 'chat_subscribed') {
        if (frame.isProcessing === false) {
          const existing = activeRuns.get(sid);
          if (existing) {
            transitionState(sid, frame, focusedSessionId, 'idle');
            activeRuns.delete(sid);
          }
          return;
        }
        if (frame.isProcessing === true) {
          const pending = Array.isArray(frame.pendingPermissions) ? frame.pendingPermissions : [];
          if (pending.length > 0) {
            const first = pending[0] as { toolName?: unknown } | undefined;
            const rawTool = typeof first?.toolName === 'string' ? first.toolName.slice(0, 64) : undefined;
            transitionState(sid, frame, focusedSessionId, 'waiting_approval', rawTool);
          } else {
            transitionState(sid, frame, focusedSessionId, 'thinking');
          }
        }
        return;
      }

      if (kind === 'protocol_error') {
        if (frame.code !== 'NO_SUCH_TASK' && frame.code !== 'TASK_ID_REQUIRED') {
          const run = transitionState(sid, frame, focusedSessionId, 'error');
          seq += 1;
          emit({
            type: 'chat:turn-finished',
            seq,
            timestamp: now,
            sessionId: run.sessionId,
            turnId: run.turnId,
            runId: run.runId,
            outcome: 'error',
          });
          activeRuns.delete(sid);
        }
        return;
      }

      if (kind === 'user_message' || kind === 'chat_user_sent') {
        const run = ensureRun(sid, frame, focusedSessionId);
        seq += 1;
        emit({ type: 'chat:user-sent', seq, timestamp: now, sessionId: sid, turnId: run.turnId });
        transitionState(sid, frame, focusedSessionId, 'thinking');
        return;
      }

      if (kind === 'status') {
        const text = typeof frame.text === 'string' ? frame.text : '';
        if (
          text === 'prompt_suggestion_turn'
          || text === 'prompt_suggestion'
          || text === 'context_usage'
          || text === 'usage_limit'
          || text === 'token_budget'
        ) {
          return;
        }
        transitionState(sid, frame, focusedSessionId, 'thinking');
        return;
      }

      if (kind === 'loading_progress' || kind === 'thinking') {
        transitionState(sid, frame, focusedSessionId, 'thinking');
        return;
      }

      if (kind === 'stream_delta') {
        transitionState(sid, frame, focusedSessionId, 'streaming');
        return;
      }

      if (kind === 'tool_use') {
        const rawTool = typeof frame.toolName === 'string'
          ? frame.toolName.slice(0, 64)
          : typeof frame.name === 'string'
            ? frame.name.slice(0, 64)
            : undefined;
        transitionState(sid, frame, focusedSessionId, 'tool_use', rawTool);
        return;
      }

      if (kind === 'permission_request') {
        const rawTool = typeof frame.toolName === 'string' ? frame.toolName.slice(0, 64) : undefined;
        transitionState(sid, frame, focusedSessionId, 'waiting_approval', rawTool);
        return;
      }

      if (kind === 'permission_resolved' || kind === 'permission_cancelled') {
        transitionState(sid, frame, focusedSessionId, 'thinking');
        return;
      }

      if (kind === 'complete') {
        const outcome: 'completed' | 'cancelled' | 'error' = frame.aborted === true
          ? 'cancelled'
          : frame.success === false
            ? 'error'
            : 'completed';
        const run = transitionState(sid, frame, focusedSessionId, outcome);
        seq += 1;
        emit({
          type: 'chat:turn-finished',
          seq,
          timestamp: now,
          sessionId: run.sessionId,
          turnId: run.turnId,
          runId: run.runId,
          outcome,
        });
        activeRuns.delete(sid);
      }
    },

    setConnectionStatus(status, reconnected = false) {
      if (connection === status && !reconnected) return;
      connection = status;
      seq += 1;
      emit({
        type: 'connection:status',
        seq,
        timestamp: Date.now(),
        status,
        ...(reconnected ? { reconnected: true } : {}),
      });
    },

    on(type, cb) {
      let bucket = listeners.get(type);
      if (!bucket) {
        bucket = new Set();
        listeners.set(type, bucket);
      }
      bucket.add(cb);
      return () => {
        bucket?.delete(cb);
      };
    },

    getSnapshot() {
      return {
        connection,
        activeRuns: [...activeRuns.values()].map((r) => ({ ...r })),
      };
    },

    clear() {
      activeRuns.clear();
      listeners.clear();
    },
  };
}

export type CreateHostApiOptions = {
  plugin: Plugin;
  hostInfo: PluginHostInfo;
  signal: AbortSignal;
  getContext: () => PluginHostContext;
  subscribeContext: (cb: (ctx: PluginHostContext) => void) => () => void;
  eventBus: PluginEventBus;
  styleManager: ReturnType<typeof createPluginStyleManager>;
  allowSurface: boolean;
  onClosePanel?: () => void;
  onNotify?: (message: string, tone?: 'info' | 'success' | 'error') => void;
  onPanelDirtyChange?: (dirty: boolean) => void;
};

/** Constructs the standard PluginHostApi (v3; fully backward-compatible with v1 and v2 plugins). */
export function createPluginHostApi(options: CreateHostApiOptions): PluginHostApi {
  const { plugin, hostInfo, signal, getContext, subscribeContext, eventBus, styleManager, allowSurface } = options;
  const capabilities = new Set<string>(hostInfo.capabilities);
  const pluginName = plugin.name;
  const storagePrefix = `${PLUGIN_STORAGE_PREFIX}${pluginName}:`;
  const permissionState = getPluginPermissionState(plugin);
  const grantedSet = new Set(permissionState.granted);
  const declaredCommands = new Set((plugin.contributes?.commands ?? []).map((command) => command.id));
  const agentMembers = createPluginAgentMembers(pluginName, grantedSet, signal);
  // Server agent events reach every plugin through one bus; each listener gets the copy its grants allow.
  const onEvent: PluginHostApi['events']['on'] = (type, cb) => {
    if (!PLUGIN_AGENT_EVENT_TYPES.has(type)) return eventBus.on(type, cb);
    return eventBus.on(type, ((event: PluginAgentEvent) => {
      const visible = agentEventForPlugin(event, grantedSet);
      if (visible) (cb as (event: PluginAgentEvent) => void)(visible);
    }) as typeof cb);
  };
  const permissions = Object.freeze({
    declared: Object.freeze([...permissionState.declared]),
    granted: Object.freeze([...permissionState.granted]),
    pending: Object.freeze([...permissionState.pending]),
    has: (permission: string) => grantedSet.has(permission),
  });
  const serverStorage: NonNullable<PluginHostApi['storage']['server']> | undefined = grantedSet.has('storage:server')
    ? {
        async list() {
          return readHostResponse<PluginServerStorageListing>(await api.plugins.storageList(pluginName), 'Storage list');
        },
        async get<T = unknown>(key: string) {
          return readHostResponse<PluginServerStorageEntry & { value: T | null }>(
            await api.plugins.storageGet(pluginName, key),
            'Storage read',
          );
        },
        async set(key, value, setOptions) {
          return readHostResponse<{ key: string; revision: number; updatedAt: number }>(
            await api.plugins.storageSet(pluginName, key, value, setOptions?.ifRevision),
            'Storage write',
          );
        },
        async delete(key, deleteOptions) {
          return readHostResponse<{ key: string; deleted: boolean }>(
            await api.plugins.storageDelete(pluginName, key, deleteOptions?.ifRevision),
            'Storage delete',
          );
        },
        onChange(cb) {
          return subscribeStorageChange(pluginName, cb, signal);
        },
      }
    : undefined;

  const configApi: PluginHostApi['config'] = plugin.configSchema
    ? {
        async get() {
          return readHostResponse<PluginPublicConfig>(await api.plugins.getConfig(pluginName), 'Settings read');
        },
        async set(values) {
          return readHostResponse<PluginPublicConfig>(await api.plugins.setConfig(pluginName, values ?? {}), 'Settings write');
        },
        onChange(cb) {
          return subscribeConfigChange(pluginName, cb, signal);
        },
      }
    : undefined;
  const providable = new Set((plugin.provides ?? []).map((service) => service.name));
  const servicesApi: NonNullable<PluginHostApi['services']> = {
    provide(name, implementation) {
      if (!providable.has(name)) {
        throw new Error(`Service "${name}" is not declared in "provides" of ${pluginName}`);
      }
      if (!implementation || (typeof implementation !== 'object' && typeof implementation !== 'function')) {
        throw new Error('A service must be an object (or a function)');
      }
      return provideService(pluginName, name, implementation, signal);
    },
    get<T>(name: string) {
      return (getService(name)?.implementation ?? null) as T | null;
    },
    whenAvailable<T>(name: string, waitOptions?: { timeoutMs?: number }) {
      return whenServiceAvailable(name, signal, waitOptions?.timeoutMs) as Promise<T>;
    },
    onAvailable<T>(name: string, cb: (service: T, provider: string) => void) {
      return onServiceAvailable(name, cb as (service: unknown, provider: string) => void, signal);
    },
    onUnavailable(name, cb) {
      return onServiceUnavailable(name, cb, signal);
    },
  };

  const hostApi: PluginHostApi = {
    pluginName,
    hostVersion: hostInfo.version,
    apiVersion: hostInfo.apiVersion,
    capabilities,
    signal,

    get context(): PluginHostContext {
      return getContext();
    },

    onContextChange(cb) {
      return subscribeContext(cb);
    },

    events: {
      on: onEvent,
      getSnapshot: eventBus.getSnapshot,
      replay: agentMembers.replay,
    },

    async rpc<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
      const res = await api.plugins.rpc(pluginName, method, path, body);
      if (!res.ok) {
        let message = `RPC error ${res.status}`;
        try {
          const parsed = await res.json();
          if (typeof parsed?.error === 'string') message = parsed.error;
          else if (typeof parsed?.error?.message === 'string') message = parsed.error.message;
        } catch { /* keep HTTP status message */ }
        throw Object.assign(new Error(message), { status: res.status });
      }
      return res.json() as Promise<T>;
    },

    rpcRaw(method, path, init) {
      return api.plugins.rpcRaw(pluginName, method, path, {
        ...init,
        signal: init?.signal ?? signal,
      });
    },

    media: {
      async createUrl(path: string, ttlMs?: number) {
        const res = await api.plugins.createMediaTicket(pluginName, path, ttlMs);
        if (!res.ok) throw new Error(`Failed to create media ticket (HTTP ${res.status})`);
        const data = (await res.json()) as { url: string; expiresAt: number };
        return { url: data.url, expiresAt: data.expiresAt };
      },
    },

    assets: {
      fetch(relativePath: string) {
        return api.plugins.asset(pluginName, relativePath);
      },
    },

    ws: {
      connect() {
        const token = getStoredAuthToken();
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = new URL(`/plugin-ws/${encodeURIComponent(pluginName)}`, `${protocol}//${window.location.host}`);
        if (token) url.searchParams.set('token', token);
        return new WebSocket(url.toString());
      },
    },

    style: styleManager,

    fonts: {
      register: (font) => {
        if (signal.aborted) return () => {};
        return registerRuntimePluginFont(pluginName, plugin.displayName || pluginName, plugin.version || '0.0.0', font);
      },
      unregister: (id) => {
        unregisterRuntimePluginFont(pluginName, id);
      },
      clearAll: () => {
        clearRuntimePluginFonts(pluginName);
      },
    },

    ...(allowSurface
      ? {
          surface: {
            setWallpaperVars: (vars) => {
              if (!signal.aborted) applyWallpaperSurfaceVars(vars);
            },
            clear: () => {
              applyWallpaperSurfaceVars(null);
            },
          },
        }
      : {}),

    storage: {
      get<T = unknown>(key: string): T | null {
        try {
          const raw = localStorage.getItem(storagePrefix + key);
          return raw === null ? null : (JSON.parse(raw) as T);
        } catch {
          return null;
        }
      },
      set(key: string, value: unknown): void {
        try {
          localStorage.setItem(storagePrefix + key, JSON.stringify(value));
        } catch { /* storage quota or privacy mode */ }
      },
      remove(key: string): void {
        try {
          localStorage.removeItem(storagePrefix + key);
        } catch { /* ignore */ }
      },
      ...(serverStorage ? { server: serverStorage } : {}),
    },

    permissions,

    log(level, message) {
      const text = String(message ?? '').trim().slice(0, 4000);
      if (!text || signal.aborted) return;
      const safeLevel = level === 'warn' || level === 'error' ? level : 'info';
      void api.plugins.reportLog(pluginName, safeLevel, text).catch(() => { /* logging is best effort */ });
    },

    ...(plugin.publicAppearance
      ? {
          publicAppearance: {
            async uploadMedia(data, contentType) {
              const res = await api.plugins.uploadPublicAppearanceMedia(pluginName, data, contentType);
              if (!res.ok) throw new Error(`Failed to upload login media (HTTP ${res.status})`);
              return res.json() as Promise<{ hash: string; mimeType: string; bytes: number }>;
            },
            async publish(payload) {
              const res = await api.plugins.publishPublicAppearance(pluginName, payload);
              if (!res.ok) throw new Error(`Failed to publish login appearance (HTTP ${res.status})`);
              return res.json() as Promise<{ appearance: PublicAppearanceState }>;
            },
            async clear() {
              const res = await api.plugins.clearPublicAppearance(pluginName);
              if (!res.ok) throw new Error(`Failed to clear login appearance (HTTP ${res.status})`);
            },
          },
        }
      : {}),

    ui: {
      closePanel: () => { options.onClosePanel?.(); },
      notify: (message, tone) => { options.onNotify?.(message, tone); },
      ...(options.onPanelDirtyChange ? { setPanelDirty: options.onPanelDirtyChange } : {}),
    },

    commands: {
      register(id, handler) {
        if (!declaredCommands.has(id)) {
          throw new Error(`Command "${id}" is not declared in contributes.commands of ${pluginName}`);
        }
        if (typeof handler !== 'function') throw new Error('A command handler must be a function');
        return registerPluginCommand(pluginName, id, handler, signal);
      },
      execute(id, args) {
        return executePluginCommand(pluginName, id, args);
      },
    },

    i18n: {
      get language() {
        return getContext().locale;
      },
      get dir() {
        return getContext().dir ?? 'ltr';
      },
      t(key, vars) {
        return translatePlugin(plugin, getContext().locale, String(key), vars);
      },
    },

    ...(agentMembers.sessions ? { sessions: agentMembers.sessions } : {}),
    ...(agentMembers.chat ? { chat: agentMembers.chat } : {}),
    ...(agentMembers.claude ? { claude: agentMembers.claude } : {}),
    ...(agentMembers.notifications ? { notifications: agentMembers.notifications } : {}),
    ...(agentMembers.composer ? { composer: agentMembers.composer } : {}),

    theme: {
      tokens: () => readThemeTokens(),
      override(tokens) {
        if (signal.aborted) return () => {};
        // Doubling :root outranks `:root[data-theme=…]`, so the override wins over the active theme.
        styleManager.set(THEME_OVERRIDE_STYLE_ID, themeTokensCss(':root:root[data-theme]', tokens ?? {}));
        return () => styleManager.remove(THEME_OVERRIDE_STYLE_ID);
      },
      clear() {
        styleManager.remove(THEME_OVERRIDE_STYLE_ID);
      },
    },

    ...(configApi ? { config: configApi } : {}),
    services: servicesApi,
  };

  return hostApi;
}

export type AcquirePluginSlotParams = {
  plugin: Plugin;
  hostInfo: PluginHostInfo;
  revision: number;
  slotId: string;
  getContext: () => PluginHostContext;
  subscribeContext: (cb: (ctx: PluginHostContext) => void) => () => void;
  eventBus: PluginEventBus;
  allowSurface: boolean;
  timeoutMs?: number;
  onClosePanel?: () => void;
  onNotify?: (message: string, tone?: 'info' | 'success' | 'error') => void;
  onPanelDirtyChange?: (dirty: boolean) => void;
};

export type AcquiredPluginSlot = {
  mod: ClaudeWebPluginModule;
  hostApi: PluginHostApi;
  slotSignal: AbortSignal;
  release: () => void;
};

type ActivePluginInstance = {
  instanceKey: string;
  pluginName: string;
  controller: AbortController;
  styleManager: ReturnType<typeof createPluginStyleManager>;
  slots: Set<string>;
  activationPromise: Promise<ClaudeWebPluginModule> | null;
  activated: boolean;
  mod: ClaudeWebPluginModule | null;
};

function withLifecycleTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export type PluginInstanceSnapshot = {
  pluginName: string;
  instanceKey: string;
  slots: string[];
  activated: boolean;
};

export type PluginInstanceManager = {
  acquireSlot: (params: AcquirePluginSlotParams) => Promise<AcquiredPluginSlot>;
  forceDeactivate: (pluginName: string) => void;
  deactivateAll: () => void;
  /** Live instances and the slots they occupy, for the extension inspector. */
  listInstances: () => PluginInstanceSnapshot[];
};

/**
 * Coordinates plugin lifecycle across all slots (`background`, `overlay`, `settings`, `tab`):
 * guarantees `activate()` executes once per live plugin instance (even if multiple slots mount
 * simultaneously or only `settings`/`tab` is mounted) and `deactivate()` runs once when the
 * final slot unmounts or the plugin is disabled/updated/uninstalled/logged out.
 */
export function createPluginInstanceManager(): PluginInstanceManager {
  const instances = new Map<string, ActivePluginInstance>();

  function teardownInstance(instance: ActivePluginInstance): void {
    if (instances.get(instance.pluginName) === instance) {
      instances.delete(instance.pluginName);
    }
    instance.controller.abort();
    if (instance.activated && instance.mod) {
      instance.activated = false;
      try {
        instance.mod.deactivate?.();
      } catch (err) {
        console.error(`[Plugin:${instance.pluginName}] deactivate() failed:`, err);
      }
    }
    instance.styleManager.clearAll();
    purgePluginStyles(instance.pluginName);
    clearRuntimePluginFonts(instance.pluginName);
    unloadPluginFontFaces(instance.pluginName);
  }

  return {
    async acquireSlot(params: AcquirePluginSlotParams): Promise<AcquiredPluginSlot> {
      const {
        plugin,
        hostInfo,
        revision,
        slotId,
        getContext,
        subscribeContext,
        eventBus,
        allowSurface,
        timeoutMs = 10_000,
        onClosePanel,
        onNotify,
        onPanelDirtyChange,
      } = params;

      const entryFile = plugin.entry || 'index.js';
      const instanceKey = `${plugin.name}::${plugin.version}::${entryFile}::${revision}`;

      let instance = instances.get(plugin.name);
      if (instance && instance.instanceKey !== instanceKey) {
        teardownInstance(instance);
        instance = undefined;
      }

      if (!instance) {
        instance = {
          instanceKey,
          pluginName: plugin.name,
          controller: new AbortController(),
          styleManager: createPluginStyleManager(plugin.name),
          slots: new Set<string>(),
          activationPromise: null,
          activated: false,
          mod: null,
        };
        instances.set(plugin.name, instance);
      }

      const currentInstance = instance;
      currentInstance.slots.add(slotId);

      const slotController = new AbortController();
      const onPluginAbort = () => slotController.abort();
      if (currentInstance.controller.signal.aborted) {
        slotController.abort();
      } else {
        currentInstance.controller.signal.addEventListener('abort', onPluginAbort, { once: true });
      }

      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        currentInstance.controller.signal.removeEventListener('abort', onPluginAbort);
        slotController.abort();
        currentInstance.slots.delete(slotId);
        if (currentInstance.slots.size === 0) {
          teardownInstance(currentInstance);
        }
      };

      try {
        if (!currentInstance.activationPromise) {
          const allowActivationSurface = allowSurface || (
            getPluginSlots(plugin).includes('background')
            && (!hostInfo.activeBackgroundPlugin || hostInfo.activeBackgroundPlugin === plugin.name)
          );
          const activationHostApi = createPluginHostApi({
            plugin,
            hostInfo,
            signal: currentInstance.controller.signal,
            getContext,
            subscribeContext,
            eventBus,
            styleManager: currentInstance.styleManager,
            allowSurface: allowActivationSurface,
            onClosePanel,
            onNotify,
            onPanelDirtyChange,
          });

          currentInstance.activationPromise = (async () => {
            const [mod] = await withLifecycleTimeout(
              // Strings are ready before activate() runs, so host.i18n.t() works there.
              Promise.all([
                loadPluginModule(plugin.name, entryFile, revision),
                plugin.locales?.length ? loadPluginLocale(plugin, getContext().locale) : Promise.resolve(),
              ]),
              timeoutMs,
              `Loading ${plugin.name}`,
            );
            if (currentInstance.controller.signal.aborted) {
              return mod;
            }
            currentInstance.mod = mod;
            if (typeof mod.activate === 'function') {
              await withLifecycleTimeout(
                Promise.resolve(mod.activate(activationHostApi)),
                timeoutMs,
                `Activating ${plugin.name}`,
              );
              if (currentInstance.controller.signal.aborted) {
                try {
                  mod.deactivate?.();
                } catch (err) {
                  console.error(`[Plugin:${plugin.name}] deactivate() after abort failed:`, err);
                }
                return mod;
              }
              currentInstance.activated = true;
            }
            return mod;
          })().catch((err) => {
            if (instances.get(plugin.name) === currentInstance) {
              currentInstance.activationPromise = null;
            }
            throw err;
          });
        }

        const mod = await currentInstance.activationPromise;
        const slotHostApi = createPluginHostApi({
          plugin,
          hostInfo,
          signal: slotController.signal,
          getContext,
          subscribeContext,
          eventBus,
          styleManager: currentInstance.styleManager,
          allowSurface,
          onClosePanel,
          onNotify,
          onPanelDirtyChange,
        });

        return {
          mod,
          hostApi: slotHostApi,
          slotSignal: slotController.signal,
          release,
        };
      } catch (err) {
        release();
        throw err;
      }
    },

    forceDeactivate(pluginName: string) {
      const instance = instances.get(pluginName);
      if (instance) {
        teardownInstance(instance);
      } else {
        purgePluginStyles(pluginName);
        clearRuntimePluginFonts(pluginName);
        unloadPluginFontFaces(pluginName);
      }
      evictPluginModuleCache(pluginName);
    },

    deactivateAll() {
      for (const instance of [...instances.values()]) {
        teardownInstance(instance);
      }
      clearAllRuntimePluginFonts();
      unloadAllPluginFontFaces();
      evictPluginModuleCache();
    },

    listInstances() {
      return [...instances.values()].map((instance) => ({
        pluginName: instance.pluginName,
        instanceKey: instance.instanceKey,
        slots: [...instance.slots].sort(),
        activated: instance.activated,
      }));
    },
  };
}
