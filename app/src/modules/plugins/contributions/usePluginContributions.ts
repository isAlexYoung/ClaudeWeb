import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { useOptionalPlugins } from '@/modules/plugins/context/PluginsContext';
import { executePluginCommand } from '@/modules/plugins/contributions/commandRegistry';
import { useDocumentTheme } from '@/modules/plugins/contributions/documentTheme';
import { formatChord, isMacPlatform, pluginKeybindings } from '@/modules/plugins/contributions/keybindings';
import { resolvePluginText, usePluginStrings } from '@/modules/plugins/contributions/pluginI18n';
import { runPluginViewAction } from '@/modules/plugins/contributions/pluginServices';
import { evaluateWhen, type WhenContext } from '@/modules/plugins/contributions/when';
import type { PluginEventBus } from '@/modules/plugins/pluginRuntime';
import type { Plugin, PluginViewContribution, PluginViewProps, PluginViewSlotName } from '@/shared/types';

const MOBILE_QUERY = '(max-width: 767px)';
const ACTIVE_RUN_STATES = new Set(['thinking', 'streaming', 'tool_use', 'waiting_approval']);

function subscribeMobile(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const query = window.matchMedia(MOBILE_QUERY);
  query.addEventListener?.('change', onChange);
  return () => query.removeEventListener?.('change', onChange);
}

function readMobile(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.(MOBILE_QUERY).matches);
}

function isSessionRunning(eventBus: PluginEventBus | undefined, sessionId: string | null): boolean {
  if (!eventBus || !sessionId) return false;
  return eventBus.getSnapshot().activeRuns.some(
    (run) => run.sessionId === sessionId && ACTIVE_RUN_STATES.has(run.state),
  );
}

/** Whether the agent is working in `sessionId`, kept current from the plugin event bus. */
export function useSessionRunning(sessionId: string | null): boolean {
  const eventBus = useOptionalPlugins()?.eventBus;
  const subscribe = useCallback((onChange: () => void) => {
    if (!eventBus) return () => {};
    const offState = eventBus.on('agent:state', onChange);
    const offFinished = eventBus.on('chat:turn-finished', onChange);
    return () => {
      offState();
      offFinished();
    };
  }, [eventBus]);
  return useSyncExternalStore(
    subscribe,
    () => isSessionRunning(eventBus, sessionId),
    () => false,
  );
}

/** Values the `when` clauses of plugin contributions can test. */
export function useWhenContext(): WhenContext {
  const plugins = useOptionalPlugins();
  const themeMode = useDocumentTheme();
  const { i18n } = useTranslation();
  const isMobile = useSyncExternalStore(subscribeMobile, readMobile, () => false);
  const project = plugins?.workspaceContext.project ?? null;
  const sessionId = plugins?.workspaceContext.session?.id ?? null;
  const isRunning = useSessionRunning(sessionId);
  return useMemo(() => ({
    isMobile,
    hasProject: Boolean(project),
    hasSession: Boolean(sessionId),
    isRunning,
    themeMode,
    locale: i18n.language,
  }), [i18n.language, isMobile, isRunning, project, sessionId, themeMode]);
}

/** Plugins whose contributions may show right now (enabled, compatible, not paused). */
export function useContributingPlugins(): Plugin[] {
  const plugins = useOptionalPlugins();
  const list = plugins?.plugins;
  const safeMode = plugins?.safeMode ?? false;
  const blocked = plugins?.bootBlockedPlugins;
  return useMemo(() => {
    if (!list || safeMode) return [];
    return list.filter((plugin) => (
      plugin.enabled
      && plugin.compatible !== false
      && !blocked?.has(plugin.name)
      && plugin.contributes
    ));
  }, [blocked, list, safeMode]);
}

export type ResolvedPluginView = PluginViewContribution & {
  plugin: Plugin;
  /** Title in the interface language. */
  label: string;
  revision: number;
};

/**
 * Views contributed to `slot`, sorted by `order` then plugin name. For keyed slots
 * (`tool.view`, `markdown.fence`) pass `key` to get the views registered for it.
 */
export function usePluginViews(slot: PluginViewSlotName, key?: string | null): ResolvedPluginView[] {
  const plugins = useOptionalPlugins();
  const contributing = useContributingPlugins();
  const when = useWhenContext();
  const { i18n } = useTranslation();
  const stringsVersion = usePluginStrings(contributing, i18n.language);
  const revisions = plugins?.pluginRevisions;
  const normalizedKey = key == null ? null : key.toLowerCase();

  return useMemo(() => {
    void stringsVersion;
    const views: ResolvedPluginView[] = [];
    for (const plugin of contributing) {
      const hidden = new Set(plugin.hiddenViews ?? []);
      for (const view of plugin.contributes?.views ?? []) {
        if (view.slot !== slot || hidden.has(view.id)) continue;
        if (normalizedKey !== null && (view.key ?? '').toLowerCase() !== normalizedKey) continue;
        if (view.when && !evaluateWhen(view.when, when)) continue;
        views.push({
          ...view,
          plugin,
          label: resolvePluginText(plugin, i18n.language, view.title),
          revision: revisions?.[plugin.name] ?? 0,
        });
      }
    }
    return views.sort((a, b) => a.order - b.order || a.plugin.name.localeCompare(b.plugin.name) || a.id.localeCompare(b.id));
  }, [contributing, i18n.language, normalizedKey, revisions, slot, stringsVersion, when]);
}

/** Settings tab id of a plugin settings page: `plugin:<plugin>:<view>`. */
export function pluginSettingsTabId(pluginName: string, viewId: string): `plugin:${string}` {
  return `plugin:${pluginName}:${viewId}`;
}

/** The first view registered for a keyed slot, or null so the caller renders its own content. */
export function usePluginKeyedView(slot: 'tool.view' | 'markdown.fence', key: string | null | undefined): ResolvedPluginView | null {
  const views = usePluginViews(slot, key ?? '');
  return key ? views[0] ?? null : null;
}

export type PluginActionItem<S extends PluginViewSlotName> = ResolvedPluginView & {
  run: (props: PluginViewProps[S]) => void;
};

/** Menu entries and buttons plugins add to an action slot; `run` reports failures as a toast. */
export function usePluginActions<S extends PluginViewSlotName>(slot: S): PluginActionItem<S>[] {
  const views = usePluginViews(slot);
  const notify = useOptionalPlugins()?.notifyPlugin;
  return useMemo(() => views.map((view) => ({
    ...view,
    run: (props: PluginViewProps[S]) => {
      runPluginViewAction(view.plugin.name, view.id, props).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[Plugin:${view.plugin.name}] ${slot} "${view.id}" failed:`, err);
        notify?.(message, 'error');
        void Promise.resolve(api.plugins.reportLog(view.plugin.name, 'error', `${slot} "${view.id}": ${message}`)).catch(() => undefined);
      });
    },
  })), [notify, slot, views]);
}

export type ResolvedPluginCommand = {
  key: string;
  pluginName: string;
  pluginLabel: string;
  id: string;
  title: string;
  category: string | null;
  icon: string | null;
  shortcut: string | null;
  run: () => void;
};

/** Commands for the command palette, with titles in the interface language and their shortcut. */
export function usePluginCommands(): ResolvedPluginCommand[] {
  const contributing = useContributingPlugins();
  const when = useWhenContext();
  const notify = useOptionalPlugins()?.notifyPlugin;
  const { i18n } = useTranslation();
  const stringsVersion = usePluginStrings(contributing, i18n.language);

  return useMemo(() => {
    void stringsVersion;
    const isMac = isMacPlatform();
    const commands: ResolvedPluginCommand[] = [];
    for (const plugin of contributing) {
      const bindings = pluginKeybindings(plugin, isMac);
      for (const command of plugin.contributes?.commands ?? []) {
        if (command.when && !evaluateWhen(command.when, when)) continue;
        const chord = bindings.find((entry) => entry.command === command.id)?.chord ?? null;
        commands.push({
          key: `${plugin.name}:${command.id}`,
          pluginName: plugin.name,
          pluginLabel: resolvePluginText(plugin, i18n.language, plugin.displayName),
          id: command.id,
          title: resolvePluginText(plugin, i18n.language, command.title),
          category: command.category ? resolvePluginText(plugin, i18n.language, command.category) : null,
          icon: command.icon,
          shortcut: chord ? formatChord(chord, isMac) : null,
          run: () => {
            executePluginCommand(plugin.name, command.id).catch((err: unknown) => {
              const message = err instanceof Error ? err.message : String(err);
              console.error(`[Plugin:${plugin.name}] command "${command.id}" failed:`, err);
              notify?.(message, 'error');
            });
          },
        });
      }
    }
    return commands.sort((a, b) => (a.category ?? '').localeCompare(b.category ?? '') || a.title.localeCompare(b.title));
  }, [contributing, i18n.language, notify, stringsVersion, when]);
}
