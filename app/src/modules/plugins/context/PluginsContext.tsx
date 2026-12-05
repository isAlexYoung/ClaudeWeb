import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { api, readApiErrorMessage } from '@/shared/api';
import {
  DEFAULT_HOST_INFO,
  clearBootBlockedPlugin,
  clearPluginSafeMode,
  createPluginEventBus,
  createPluginInstanceManager,
  isEnforcedPluginPermission,
  readBootBlockedPlugins,
  readPluginSafeMode,
} from '@/modules/plugins/pluginRuntime';
import type { PluginEventBus, PluginInstanceManager } from '@/modules/plugins/pluginRuntime';
import PluginInstallReviewDialog from '@/modules/plugins/PluginInstallReviewDialog';
import type {
  Plugin,
  PluginDependencyChoice,
  PluginDependencyState,
  PluginHostContext,
  PluginHostInfo,
  PluginInstallReview,
  PluginRuntimeState,
} from '@/shared/types';

export type InstallPluginResult = {
  success: boolean;
  error?: string;
  pluginName?: string;
  /** The manifest declares permissions the server enforces, so the user should be asked. */
  needsPermissions?: boolean;
  /** The plugin has required settings (`configSchema`), so the user should fill them in. */
  needsConfig?: boolean;
  /** Dependencies that are not installed in a fitting version, or are turned off. */
  missingDependencies?: PluginDependencyState[];
  /** Installed from an index over an older version. */
  updated?: boolean;
  /** The user declined in the install confirmation; nothing was installed. */
  cancelled?: boolean;
};

export type UpdatePluginResult = {
  success: boolean;
  error?: string;
  /** Permissions the new version asks for that were not waiting before the update. */
  newPermissions?: string[];
};

function describeInstalled(data: unknown): Pick<InstallPluginResult, 'pluginName' | 'needsPermissions' | 'needsConfig' | 'missingDependencies' | 'updated'> {
  const body = data as { plugin?: Partial<Plugin>; missingDependencies?: unknown; updated?: unknown; reviewed?: unknown } | null;
  const plugin = body?.plugin;
  const permissions = Array.isArray(plugin?.permissions) ? plugin.permissions : [];
  const pending = Array.isArray(plugin?.pendingPermissions) ? plugin.pendingPermissions : null;
  return {
    pluginName: typeof plugin?.name === 'string' ? plugin.name : undefined,
    // The install confirmation already asked; otherwise ask for what still waits for approval.
    needsPermissions: body?.reviewed === true
      ? false
      : pending
        ? pending.length > 0
        : permissions.some((permission) => typeof permission === 'string' && isEnforcedPluginPermission(permission)),
    needsConfig: Boolean(plugin?.configSchema?.fields?.some((field) => field.required)),
    missingDependencies: Array.isArray(body?.missingDependencies) ? body.missingDependencies as PluginDependencyState[] : [],
    updated: body?.updated === true,
  };
}

export type TogglePluginResult = {
  success: boolean;
  error: string | null;
  code?: string;
  activeBackgroundPlugin?: string;
};

export type PluginToast = {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
};

export type PluginWorkspaceSnapshot = {
  route: PluginHostContext['route'];
  project: PluginHostContext['project'];
  session: PluginHostContext['session'];
};

const EMPTY_WORKSPACE_SNAPSHOT: PluginWorkspaceSnapshot = {
  route: 'workspace',
  project: null,
  session: null,
};

type PluginsContextValue = {
  plugins: Plugin[];
  hostInfo: PluginHostInfo;
  loading: boolean;
  pluginsError: string | null;
  safeMode: boolean;
  exitSafeMode: () => void;
  bootBlockedPlugins: ReadonlySet<string>;
  clearBootBlocked: (name: string) => void;
  runtimeStates: Record<string, PluginRuntimeState>;
  setPluginRuntimeState: (name: string, state: PluginRuntimeState | null) => void;
  pluginRevisions: Record<string, number>;
  workspaceContext: PluginWorkspaceSnapshot;
  setWorkspaceContext: (next: PluginWorkspaceSnapshot) => void;
  openPanelPlugin: string | null;
  openPluginPanel: (name: string) => void;
  closePluginPanel: (force?: boolean) => void;
  panelDirty: boolean;
  setPanelDirty: (dirty: boolean) => void;
  panelClosePromptOpen: boolean;
  cancelPanelClosePrompt: () => void;
  confirmDiscardAndClosePanel: () => void;
  toast: PluginToast | null;
  notifyPlugin: (message: string, tone?: 'info' | 'success' | 'error') => void;
  eventBus: PluginEventBus;
  instanceManager: PluginInstanceManager;
  refreshPlugins: () => Promise<void>;
  /** Installs from a git URL (`#tag`, `#branch` or `#commit` to pin) or `npm:<package>@<range>`. */
  installPlugin: (url: string, options?: { directory?: string }) => Promise<InstallPluginResult>;
  /** Installs a `.tgz` of a plugin folder. */
  installPluginUpload: (file: File) => Promise<InstallPluginResult>;
  /** Installs, or updates, a plugin listed by an added index. */
  installPluginFromIndex: (name: string, indexUrl?: string) => Promise<InstallPluginResult>;
  registerDevPlugin: (path: string) => Promise<InstallPluginResult>;
  setPluginPermissions: (name: string, granted: string[]) => Promise<{ success: boolean; error?: string }>;
  /** Tears the plugin's frontend down and loads it again (after a dev change or a permission change). */
  reloadPlugin: (name: string) => void;
  /** `force` removes it even though enabled plugins depend on it (`409 PLUGIN_REQUIRED` otherwise). */
  uninstallPlugin: (name: string, options?: { removeData?: boolean; force?: boolean }) => Promise<{ success: boolean; error?: string }>;
  updatePlugin: (name: string) => Promise<UpdatePluginResult>;
  restartPlugin: (name: string) => Promise<{ success: boolean; error?: string }>;
  togglePlugin: (
    name: string,
    enabled: boolean,
    options?: { takeoverBackground?: boolean },
  ) => Promise<TogglePluginResult>;
  setActiveBackground: (name: string | null) => Promise<{ success: boolean; error?: string }>;
};

const PluginsContext = createContext<PluginsContextValue | null>(null);

export function usePlugins() {
  const context = useContext(PluginsContext);
  if (!context) {
    throw new Error('usePlugins must be used within a PluginsProvider');
  }
  return context;
}

/** Optional hook for shared shells (like Settings or WorkspaceMain) that may be tested without PluginsProvider. */
export function useOptionalPlugins() {
  return useContext(PluginsContext);
}

/** Mounted by the app root so the plugins and project-workspace modules can read and mutate installed plugins through usePlugins. */
export function PluginsProvider({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  // The install confirmation on screen, and how to answer the install waiting for it.
  const [installReview, setInstallReview] = useState<{
    review: PluginInstallReview;
    decide: (granted: string[] | null, dependencies?: PluginDependencyChoice[]) => void;
  } | null>(null);
  const [hostInfo, setHostInfo] = useState<PluginHostInfo>(DEFAULT_HOST_INFO);
  const [loading, setLoading] = useState(true);
  const [pluginsError, setPluginsError] = useState<string | null>(null);
  const [safeMode, setSafeMode] = useState<boolean>(() => readPluginSafeMode());
  const [bootBlockedPlugins, setBootBlockedPlugins] = useState<Set<string>>(() => readBootBlockedPlugins());
  const [runtimeStates, setRuntimeStates] = useState<Record<string, PluginRuntimeState>>({});
  const [pluginRevisions, setPluginRevisions] = useState<Record<string, number>>({});
  const [workspaceContext, setWorkspaceContextState] = useState<PluginWorkspaceSnapshot>(EMPTY_WORKSPACE_SNAPSHOT);
  const [openPanelPlugin, setOpenPanelPlugin] = useState<string | null>(null);
  const [panelDirty, setPanelDirtyState] = useState(false);
  const [panelClosePromptOpen, setPanelClosePromptOpen] = useState(false);
  const [toast, setToast] = useState<PluginToast | null>(null);

  const panelDirtyRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  // A slow read started before uninstall must never replace a newer catalog.
  const pluginListRequestRef = useRef(0);
  // The last frontend failure reported per plugin, so one failure is logged once.
  const reportedFailuresRef = useRef(new Map<string, string>());
  // A local permission change and its WebSocket echo should reload the plugin only once.
  const recentReloadsRef = useRef(new Map<string, number>());
  const eventBus = useMemo(() => createPluginEventBus(), []);
  const instanceManager = useMemo(() => createPluginInstanceManager(), []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    instanceManager.deactivateAll();
    eventBus.clear();
  }, [eventBus, instanceManager]);

  const setWorkspaceContext = useCallback((next: PluginWorkspaceSnapshot) => {
    setWorkspaceContextState((prev) => {
      if (
        prev.route === next.route
        && prev.project?.name === next.project?.name
        && prev.project?.path === next.project?.path
        && prev.session?.id === next.session?.id
        && prev.session?.title === next.session?.title
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const setPanelDirty = useCallback((dirty: boolean) => {
    panelDirtyRef.current = dirty;
    setPanelDirtyState(dirty);
  }, []);

  const notifyPlugin = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    const trimmed = String(message || '').trim();
    if (!trimmed) return;
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ id: Date.now(), message: trimmed, tone });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 3500);
  }, []);

  const openPluginPanel = useCallback((name: string) => {
    panelDirtyRef.current = false;
    setPanelDirtyState(false);
    setPanelClosePromptOpen(false);
    setOpenPanelPlugin(name);
  }, []);

  const closePluginPanel = useCallback((force = false) => {
    if (!force && panelDirtyRef.current) {
      setPanelClosePromptOpen(true);
      return;
    }
    panelDirtyRef.current = false;
    setPanelDirtyState(false);
    setPanelClosePromptOpen(false);
    setOpenPanelPlugin(null);
  }, []);

  const cancelPanelClosePrompt = useCallback(() => {
    setPanelClosePromptOpen(false);
  }, []);

  const confirmDiscardAndClosePanel = useCallback(() => {
    panelDirtyRef.current = false;
    setPanelDirtyState(false);
    setPanelClosePromptOpen(false);
    setOpenPanelPlugin(null);
  }, []);

  const bumpPluginRevision = useCallback((name: string) => {
    setPluginRevisions((prev) => ({ ...prev, [name]: (prev[name] ?? 0) + 1 }));
  }, []);

  const setPluginRuntimeState = useCallback((name: string, state: PluginRuntimeState | null) => {
    if (state?.status === 'failed' && state.error && !state.bootBlocked) {
      if (reportedFailuresRef.current.get(name) !== state.error) {
        reportedFailuresRef.current.set(name, state.error);
        try {
          void Promise.resolve(api.plugins.reportLog(name, 'error', state.error)).catch(() => { /* best effort */ });
        } catch { /* logging must never break the runtime */ }
      }
    } else if (state?.status === 'active' || state === null) {
      reportedFailuresRef.current.delete(name);
    }
    setRuntimeStates((prev) => {
      if (state === null) {
        if (!(name in prev)) return prev;
        const next = { ...prev };
        delete next[name];
        return next;
      }
      const existing = prev[name];
      if (
        existing
        && existing.status === state.status
        && existing.error === state.error
        && existing.bootBlocked === state.bootBlocked
      ) {
        return prev;
      }
      return { ...prev, [name]: state };
    });
  }, []);

  const exitSafeMode = useCallback(() => {
    clearPluginSafeMode();
    setSafeMode(false);
  }, []);

  const clearBootBlocked = useCallback((name: string) => {
    clearBootBlockedPlugin(name);
    setBootBlockedPlugins((prev) => {
      if (!prev.has(name)) return prev;
      const next = new Set(prev);
      next.delete(name);
      return next;
    });
    bumpPluginRevision(name);
  }, [bumpPluginRevision]);

  const refreshPlugins = useCallback(async () => {
    const requestId = ++pluginListRequestRef.current;
    try {
      const res = await api.plugins.list();
      if (res.ok) {
        const data = await res.json();
        if (requestId !== pluginListRequestRef.current) return;
        setPlugins(data.plugins || []);
        if (data.host && typeof data.host === 'object') {
          setHostInfo({
            version: typeof data.host.version === 'string' ? data.host.version : DEFAULT_HOST_INFO.version,
            apiVersion: typeof data.host.apiVersion === 'number' ? data.host.apiVersion : DEFAULT_HOST_INFO.apiVersion,
            capabilities: Array.isArray(data.host.capabilities)
              ? data.host.capabilities
              : DEFAULT_HOST_INFO.capabilities,
            activeBackgroundPlugin: typeof data.host.activeBackgroundPlugin === 'string'
              ? data.host.activeBackgroundPlugin
              : null,
          });
        }
        setPluginsError(null);
      } else {
        let errorMessage = `Failed to fetch plugins (${res.status})`;
        try {
          const data = await res.json();
          errorMessage = readApiErrorMessage(data) ?? errorMessage;
        } catch {
          errorMessage = res.statusText || errorMessage;
        }
        if (requestId === pluginListRequestRef.current) setPluginsError(errorMessage);
      }
    } catch (err) {
      if (requestId !== pluginListRequestRef.current) return;
      const message = err instanceof Error ? err.message : 'Failed to fetch plugins';
      setPluginsError(message);
      console.error('[Plugins] Failed to fetch plugins:', err);
    } finally {
      if (requestId === pluginListRequestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshPlugins();
  }, [refreshPlugins]);

  const runInstall = useCallback(async (request: () => Promise<Response>): Promise<InstallPluginResult> => {
    try {
      const res = await request();
      const data = await res.json().catch(() => null);
      if (res.ok) {
        const described = describeInstalled(data);
        if (described.updated && described.pluginName) {
          // An update over a running plugin: drop the old bundle before reading the new manifest.
          instanceManager.forceDeactivate(described.pluginName);
          clearBootBlockedPlugin(described.pluginName);
          bumpPluginRevision(described.pluginName);
        }
        await refreshPlugins();
        return { success: true, ...described };
      }
      return { success: false, error: readApiErrorMessage(data) ?? 'Install failed' };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Install failed' };
    }
  }, [bumpPluginRevision, instanceManager, refreshPlugins]);

  const language = i18n?.language;

  /**
   * Installs in two steps: the server fetches the source and describes it (nothing in it
   * runs), the user confirms in PluginInstallReviewDialog with the permissions to grant,
   * and only then is it built and installed. Declining drops the fetched source.
   * Dependencies the user ticked follow one by one from their index, each with its own
   * confirmation (a missing one) or as an update (an installed one that does not fit).
   */
  const runReviewedInstall = useCallback(async (request: () => Promise<Response>): Promise<InstallPluginResult> => {
    const reviewed = async (next: () => Promise<Response>): Promise<InstallPluginResult> => {
      let review: PluginInstallReview;
      try {
        const res = await next();
        const data = await res.json().catch(() => null);
        if (!res.ok) return { success: false, error: readApiErrorMessage(data) ?? 'Install failed' };
        review = data as PluginInstallReview;
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Install failed' };
      }
      const decision = await new Promise<{ granted: string[]; dependencies: PluginDependencyChoice[] } | null>((resolve) => {
        setInstallReview({
          review,
          decide: (granted, dependencies = []) => resolve(granted === null ? null : { granted, dependencies }),
        });
      });
      setInstallReview(null);
      if (decision === null) {
        void api.plugins.discardInstall(review.id).catch(() => undefined);
        return { success: false, cancelled: true };
      }
      const result = await runInstall(() => api.plugins.confirmInstall(review.id, decision.granted));
      if (!result.success || decision.dependencies.length === 0) return result;
      const installed = new Set<string>();
      for (const dependency of decision.dependencies) {
        const outcome = dependency.status === 'missing'
          ? await reviewed(() => api.plugins.reviewFromIndex(dependency.name, dependency.indexUrl, language))
          : await runInstall(() => api.plugins.installFromIndex(dependency.name, dependency.indexUrl));
        if (outcome.success) installed.add(dependency.name);
      }
      return {
        ...result,
        missingDependencies: (result.missingDependencies ?? []).filter((dependency) => !installed.has(dependency.name)),
      };
    };
    return reviewed(request);
  }, [language, runInstall]);

  const installPlugin = useCallback(
    (url: string, options?: { directory?: string }) => runReviewedInstall(() => api.plugins.reviewInstall(url, { ...options, language })),
    [language, runReviewedInstall],
  );
  const installPluginUpload = useCallback(
    (file: File) => runReviewedInstall(() => api.plugins.reviewUpload(file, file.name, language)),
    [language, runReviewedInstall],
  );
  const installPluginFromIndex = useCallback(
    (name: string, indexUrl?: string) => (plugins.some((plugin) => plugin.name === name)
      // An installed plugin is updated in place; permissions the new version adds wait for approval.
      ? runInstall(() => api.plugins.installFromIndex(name, indexUrl))
      : runReviewedInstall(() => api.plugins.reviewFromIndex(name, indexUrl, language))),
    [language, plugins, runInstall, runReviewedInstall],
  );

  const registerDevPlugin = useCallback(async (path: string): Promise<InstallPluginResult> => {
    try {
      const res = await api.plugins.registerDev(path);
      const data = await res.json();
      if (res.ok) {
        await refreshPlugins();
        return { success: true, ...describeInstalled(data) };
      }
      return { success: false, error: readApiErrorMessage(data) ?? 'Could not load the development plugin' };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Could not load the development plugin' };
    }
  }, [refreshPlugins]);

  const reloadPlugin = useCallback((name: string) => {
    const now = Date.now();
    const last = recentReloadsRef.current.get(name) ?? 0;
    if (now - last < 1000) return;
    recentReloadsRef.current.set(name, now);
    instanceManager.forceDeactivate(name);
    reportedFailuresRef.current.delete(name);
    clearBootBlocked(name);
  }, [clearBootBlocked, instanceManager]);

  const setPluginPermissions = useCallback(async (name: string, granted: string[]) => {
    try {
      const res = await api.plugins.setPermissions(name, granted);
      const data = await res.json();
      if (res.ok) {
        await refreshPlugins();
        reloadPlugin(name);
        return { success: true };
      }
      return { success: false, error: readApiErrorMessage(data) ?? 'Could not save permissions' };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Could not save permissions' };
    }
  }, [refreshPlugins, reloadPlugin]);

  const uninstallPlugin = useCallback(async (name: string, options?: { removeData?: boolean; force?: boolean }) => {
    try {
      if (openPanelPlugin === name) {
        closePluginPanel(true);
      }
      const res = await api.plugins.uninstall(name, options);
      const data = await res.json();
      if (res.ok) {
        instanceManager.forceDeactivate(name);
        clearBootBlockedPlugin(name);
        setPluginRuntimeState(name, null);
        setPlugins(previous => previous.filter(plugin => plugin.name !== name));
        setHostInfo(previous => previous.activeBackgroundPlugin === name
          ? { ...previous, activeBackgroundPlugin: null }
          : previous);
        await refreshPlugins();
        return { success: true };
      }
      return { success: false, error: readApiErrorMessage(data) ?? 'Uninstall failed' };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Uninstall failed' };
    }
  }, [closePluginPanel, instanceManager, openPanelPlugin, refreshPlugins, setPluginRuntimeState]);

  const updatePlugin = useCallback(async (name: string): Promise<UpdatePluginResult> => {
    const pendingBefore = new Set(plugins.find((plugin) => plugin.name === name)?.pendingPermissions ?? []);
    try {
      // Force-close an open settings drawer for this plugin before updating so it does not hold stale bundles.
      if (openPanelPlugin === name) {
        closePluginPanel(true);
      }
      const res = await api.plugins.update(name);
      const data = await res.json();
      if (res.ok) {
        instanceManager.forceDeactivate(name);
        clearBootBlockedPlugin(name);
        setBootBlockedPlugins((prev) => {
          if (!prev.has(name)) return prev;
          const next = new Set(prev);
          next.delete(name);
          return next;
        });
        bumpPluginRevision(name);
        await refreshPlugins();
        const updated = (data as { plugin?: Partial<Plugin> } | null)?.plugin;
        const pendingAfter = Array.isArray(updated?.pendingPermissions) ? updated.pendingPermissions : [];
        return { success: true, newPermissions: pendingAfter.filter((permission) => !pendingBefore.has(permission)) };
      }
      return { success: false, error: readApiErrorMessage(data) ?? 'Update failed' };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Update failed' };
    }
  }, [bumpPluginRevision, closePluginPanel, instanceManager, openPanelPlugin, plugins, refreshPlugins]);

  const restartPlugin = useCallback(async (name: string) => {
    try {
      const res = await api.plugins.restart(name);
      const data = await res.json();
      if (res.ok) {
        instanceManager.forceDeactivate(name);
        clearBootBlocked(name);
        await refreshPlugins();
        return { success: true };
      }
      return { success: false, error: readApiErrorMessage(data) ?? 'Restart failed' };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Restart failed' };
    }
  }, [clearBootBlocked, instanceManager, refreshPlugins]);

  const togglePlugin = useCallback(async (
    name: string,
    enabled: boolean,
    options?: { takeoverBackground?: boolean },
  ): Promise<TogglePluginResult> => {
    try {
      if (!enabled && openPanelPlugin === name) {
        closePluginPanel(true);
      }
      const res = await api.plugins.toggle(name, enabled, options);
      if (!res.ok) {
        let errorMessage = `Toggle failed (${res.status})`;
        let code: string | undefined;
        let activeBackgroundPlugin: string | undefined;
        try {
          const data = await res.json();
          errorMessage = readApiErrorMessage(data) ?? errorMessage;
          if (typeof data?.error?.code === 'string') {
            code = data.error.code;
          }
          if (typeof data?.error?.details?.activePlugin === 'string') {
            activeBackgroundPlugin = data.error.details.activePlugin;
          } else if (typeof data?.error?.details?.activeBackgroundPlugin === 'string') {
            activeBackgroundPlugin = data.error.details.activeBackgroundPlugin;
          }
        } catch {
          errorMessage = res.statusText || errorMessage;
        }
        return { success: false, error: errorMessage, code, activeBackgroundPlugin };
      }
      if (!enabled) {
        instanceManager.forceDeactivate(name);
      }
      await refreshPlugins();
      return { success: true, error: null };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Toggle failed' };
    }
  }, [closePluginPanel, instanceManager, openPanelPlugin, refreshPlugins]);

  const setActiveBackground = useCallback(async (name: string | null) => {
    try {
      const res = await api.plugins.setActiveBackground(name);
      const data = await res.json();
      if (res.ok) {
        await refreshPlugins();
        return { success: true };
      }
      return { success: false, error: readApiErrorMessage(data) ?? 'Failed to switch active background plugin' };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to switch active background plugin',
      };
    }
  }, [refreshPlugins]);

  // Built once per change: an inline object would re-render every consumer on
  // any render of this provider.
  const value = useMemo(
    () => ({
      plugins,
      hostInfo,
      loading,
      pluginsError,
      safeMode,
      exitSafeMode,
      bootBlockedPlugins,
      clearBootBlocked,
      runtimeStates,
      setPluginRuntimeState,
      pluginRevisions,
      workspaceContext,
      setWorkspaceContext,
      openPanelPlugin,
      openPluginPanel,
      closePluginPanel,
      panelDirty,
      setPanelDirty,
      panelClosePromptOpen,
      cancelPanelClosePrompt,
      confirmDiscardAndClosePanel,
      toast,
      notifyPlugin,
      eventBus,
      instanceManager,
      refreshPlugins,
      installPlugin,
      installPluginUpload,
      installPluginFromIndex,
      registerDevPlugin,
      setPluginPermissions,
      reloadPlugin,
      uninstallPlugin,
      updatePlugin,
      restartPlugin,
      togglePlugin,
      setActiveBackground,
    }),
    [
      bootBlockedPlugins,
      cancelPanelClosePrompt,
      clearBootBlocked,
      closePluginPanel,
      confirmDiscardAndClosePanel,
      eventBus,
      exitSafeMode,
      hostInfo,
      installPlugin,
      installPluginFromIndex,
      installPluginUpload,
      instanceManager,
      loading,
      notifyPlugin,
      openPanelPlugin,
      openPluginPanel,
      panelClosePromptOpen,
      panelDirty,
      pluginRevisions,
      plugins,
      pluginsError,
      refreshPlugins,
      registerDevPlugin,
      reloadPlugin,
      restartPlugin,
      runtimeStates,
      safeMode,
      setActiveBackground,
      setPanelDirty,
      setPluginPermissions,
      setPluginRuntimeState,
      setWorkspaceContext,
      toast,
      togglePlugin,
      uninstallPlugin,
      updatePlugin,
      workspaceContext,
    ],
  );

  return (
    <PluginsContext.Provider value={value}>
      {children}
      <PluginInstallReviewDialog
        review={installReview?.review ?? null}
        onDecide={(granted, dependencies) => installReview?.decide(granted, dependencies)}
      />
    </PluginsContext.Provider>
  );
}
