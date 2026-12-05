import { useEffect, useMemo, useRef } from 'react';

import { api } from '@/shared/api';
import { usePlugins } from '@/modules/plugins/context/PluginsContext';
import { executePluginCommand } from '@/modules/plugins/contributions/commandRegistry';
import {
  chordFromEvent,
  isBuiltInChord,
  isMacPlatform,
  pluginKeybindings,
  resolveChord,
  shouldIgnoreWhileTyping,
} from '@/modules/plugins/contributions/keybindings';
import {
  needsPluginService,
  setPluginService,
} from '@/modules/plugins/contributions/pluginServices';
import { useContributingPlugins, useWhenContext } from '@/modules/plugins/contributions/usePluginContributions';
import { evaluateWhen } from '@/modules/plugins/contributions/when';
import type { PluginHostContext, Plugin } from '@/shared/types';

type ServiceProps = {
  plugin: Plugin;
  revision: number;
  getContext: () => PluginHostContext;
  subscribeContext: (cb: (ctx: PluginHostContext) => void) => () => void;
};

/** Keeps one plugin activated so its commands, shortcuts and menu items answer at once. */
function PluginService({ plugin, revision, getContext, subscribeContext }: ServiceProps) {
  const { hostInfo, eventBus, instanceManager, notifyPlugin } = usePlugins();
  const pluginRef = useRef(plugin);
  const hostInfoRef = useRef(hostInfo);
  useEffect(() => {
    pluginRef.current = plugin;
    hostInfoRef.current = hostInfo;
  });
  const pluginName = plugin.name;

  useEffect(() => {
    let disposed = false;
    let release: (() => void) | null = null;
    (async () => {
      try {
        const handle = await instanceManager.acquireSlot({
          plugin: pluginRef.current,
          hostInfo: hostInfoRef.current,
          revision,
          slotId: 'service',
          getContext,
          subscribeContext,
          eventBus,
          allowSurface: false,
          onNotify: notifyPlugin,
        });
        if (disposed || handle.slotSignal.aborted) {
          handle.release();
          return;
        }
        release = handle.release;
        setPluginService(pluginName, handle);
      } catch (err) {
        if (disposed) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[Plugin:${pluginName}] Failed to start:`, err);
        void Promise.resolve(api.plugins.reportLog(pluginName, 'error', `start: ${message}`)).catch(() => undefined);
      }
    })();
    return () => {
      disposed = true;
      setPluginService(pluginName, null);
      release?.();
    };
  }, [eventBus, getContext, instanceManager, notifyPlugin, pluginName, revision, subscribeContext]);

  return null;
}

type HostProps = {
  getContext: () => PluginHostContext;
  subscribeContext: (cb: (ctx: PluginHostContext) => void) => () => void;
};

/**
 * Starts plugins that contribute commands or action items, and routes their
 * keyboard shortcuts. Built-in shortcuts win over plugin shortcuts.
 */
export default function PluginServicesHost({ getContext, subscribeContext }: HostProps) {
  const { pluginRevisions, notifyPlugin } = usePlugins();
  const contributing = useContributingPlugins();
  const when = useWhenContext();

  const services = useMemo(() => contributing.filter(needsPluginService), [contributing]);

  const bindings = useMemo(() => {
    const isMac = isMacPlatform();
    const seen = new Set<string>();
    const list: Array<{ pluginName: string; command: string; resolved: string; when: string | null; commandWhen: string | null }> = [];
    // Sorted by plugin name so the first plugin to claim a chord keeps it.
    for (const plugin of [...contributing].sort((a, b) => a.name.localeCompare(b.name))) {
      const commands = new Map((plugin.contributes?.commands ?? []).map((command) => [command.id, command]));
      for (const effective of pluginKeybindings(plugin, isMac)) {
        if (!effective.chord || isBuiltInChord(effective.chord, isMac)) continue;
        const resolved = resolveChord(effective.chord, isMac);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        list.push({
          pluginName: plugin.name,
          command: effective.command,
          resolved,
          when: effective.when,
          commandWhen: commands.get(effective.command)?.when ?? null,
        });
      }
    }
    return list;
  }, [contributing]);

  const stateRef = useRef({ bindings, when, notifyPlugin });
  useEffect(() => {
    stateRef.current = { bindings, when, notifyPlugin };
  });

  useEffect(() => {
    if (bindings.length === 0) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const chord = chordFromEvent(event);
      if (!chord) return;
      const state = stateRef.current;
      const match = state.bindings.find((binding) => binding.resolved === chord);
      if (!match) return;
      if (shouldIgnoreWhileTyping(event, match.resolved)) return;
      if (match.when && !evaluateWhen(match.when, state.when)) return;
      if (match.commandWhen && !evaluateWhen(match.commandWhen, state.when)) return;
      event.preventDefault();
      event.stopPropagation();
      executePluginCommand(match.pluginName, match.command).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[Plugin:${match.pluginName}] command "${match.command}" failed:`, err);
        state.notifyPlugin(message, 'error');
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bindings.length]);

  return (
    <>
      {services.map((plugin) => (
        <PluginService
          key={`${plugin.name}@${plugin.version}:${pluginRevisions[plugin.name] ?? 0}`}
          plugin={plugin}
          revision={pluginRevisions[plugin.name] ?? 0}
          getContext={getContext}
          subscribeContext={subscribeContext}
        />
      ))}
    </>
  );
}
