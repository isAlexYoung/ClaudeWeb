import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { useOptionalPlugins } from '@/modules/plugins/context/PluginsContext';
import { useDocumentTheme } from '@/modules/plugins/contributions/documentTheme';
import { registerMountedView } from '@/modules/plugins/contributions/mountedViews';
import { getPluginHostContext, subscribePluginHostContext } from '@/modules/plugins/contributions/pluginServices';
import type { ResolvedPluginView } from '@/modules/plugins/contributions/usePluginContributions';
import { buildPluginHostContext } from '@/modules/plugins/pluginRuntime';
import type { AcquiredPluginSlot } from '@/modules/plugins/pluginRuntime';
import type { PluginViewImplementation, PluginViewProps, PluginViewSlotName } from '@/shared/types';

const MOUNT_TIMEOUT_MS = 10_000;
let viewSequence = 0;

type PluginViewHostProps<S extends PluginViewSlotName> = {
  slot: S;
  view: ResolvedPluginView;
  props: PluginViewProps[S];
  className?: string;
  /**
   * Shown while the view loads and if it fails. Keyed slots pass the built-in
   * rendering here, so a broken plugin never hides the content.
   */
  fallback?: ReactNode;
};

type Status = 'loading' | 'ready' | 'failed';

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), MOUNT_TIMEOUT_MS);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function PluginViewHostInner<S extends PluginViewSlotName>({
  slot,
  view,
  props,
  className,
  fallback,
}: PluginViewHostProps<S>) {
  const { t, i18n } = useTranslation();
  const plugins = useOptionalPlugins();
  const themeMode = useDocumentTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState<string | null>(null);

  const propsRef = useRef(props);
  // The props the view last received, so changes made while mount() was pending still arrive.
  const deliveredPropsRef = useRef(props);
  const implRef = useRef<PluginViewImplementation | null>(null);
  const handleRef = useRef<AcquiredPluginSlot | null>(null);
  const fallbackContextRef = useRef({ isDarkMode: themeMode === 'dark', themeMode, locale: i18n.language });
  const pluginsRef = useRef(plugins);
  // The plugin object is replaced on every list refresh; the parent keys this component by version.
  const pluginRef = useRef(view.plugin);
  useEffect(() => {
    pluginsRef.current = plugins;
    pluginRef.current = view.plugin;
    fallbackContextRef.current = { isDarkMode: themeMode === 'dark', themeMode, locale: i18n.language };
  });

  const pluginName = view.plugin.name;
  const viewId = view.id;
  const revision = view.revision;

  // Listed in the Inspector's "On this page" for as long as the view is mounted.
  const registrationRef = useRef<ReturnType<typeof registerMountedView> | null>(null);
  useEffect(() => {
    const registration = registerMountedView({ slot, pluginName, viewId, status: 'loading', error: null });
    registrationRef.current = registration;
    return () => {
      registration.remove();
      registrationRef.current = null;
    };
  }, [pluginName, slot, viewId]);
  useEffect(() => {
    registrationRef.current?.update({ status, error });
  }, [error, status]);

  // Mount once per plugin instance; the parent keys this component by plugin version and revision.
  useEffect(() => {
    const container = containerRef.current;
    const current = pluginsRef.current;
    if (!container || !current) return;
    let disposed = false;
    let mounted = false;
    const slotId = `view:${slot}:${viewId}:${(viewSequence += 1)}`;
    const getContext = () => getPluginHostContext(() => buildPluginHostContext({
      ...fallbackContextRef.current,
      route: current.workspaceContext.route,
      project: current.workspaceContext.project,
      session: current.workspaceContext.session,
    }));

    const fail = (err: unknown) => {
      if (disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[Plugin:${pluginName}] view "${viewId}" (${slot}) failed:`, err);
      void Promise.resolve(api.plugins.reportLog(pluginName, 'error', `view "${viewId}" (${slot}): ${message}`)).catch(() => undefined);
      setError(message);
      setStatus('failed');
    };

    (async () => {
      try {
        const handle = await current.instanceManager.acquireSlot({
          plugin: pluginRef.current,
          hostInfo: current.hostInfo,
          revision,
          slotId,
          getContext,
          subscribeContext: subscribePluginHostContext,
          eventBus: current.eventBus,
          allowSurface: false,
          onNotify: current.notifyPlugin,
        });
        if (disposed || handle.slotSignal.aborted) {
          handle.release();
          return;
        }
        handleRef.current = handle;
        const impl = handle.mod.views?.[viewId];
        if (!impl || typeof impl.mount !== 'function') {
          throw new Error(`The plugin does not export views["${viewId}"].mount`);
        }
        implRef.current = impl;
        deliveredPropsRef.current = propsRef.current;
        await withTimeout(Promise.resolve(impl.mount(container, propsRef.current, handle.hostApi)), `Mounting view "${viewId}"`);
        mounted = true;
        if (disposed) {
          try { await impl.unmount?.(container); } catch { /* ignore */ }
          handle.release();
          handleRef.current = null;
          return;
        }
        setStatus('ready');
      } catch (err) {
        fail(err);
      }
    })();

    return () => {
      disposed = true;
      const handle = handleRef.current;
      const impl = implRef.current;
      handleRef.current = null;
      implRef.current = null;
      if (mounted && impl?.unmount) {
        try { void Promise.resolve(impl.unmount(container)).catch(() => undefined); } catch { /* ignore */ }
      }
      handle?.release();
      container.replaceChildren();
    };
  }, [pluginName, revision, slot, viewId]);

  // Pass new props to a mounted view; a view without update() is mounted again.
  useEffect(() => {
    propsRef.current = props;
    const impl = implRef.current;
    const handle = handleRef.current;
    const container = containerRef.current;
    if (status !== 'ready' || !impl || !handle || !container) return;
    if (deliveredPropsRef.current === props) return;
    deliveredPropsRef.current = props;
    try {
      if (typeof impl.update === 'function') {
        // The same view object serves every mount, so it is told which container changed.
        impl.update(props, container);
        return;
      }
      void (async () => {
        await impl.unmount?.(container);
        container.replaceChildren();
        await impl.mount?.(container, props, handle.hostApi);
      })().catch((err: unknown) => {
        console.error(`[Plugin:${pluginName}] view "${viewId}" remount failed:`, err);
      });
    } catch (err) {
      console.error(`[Plugin:${pluginName}] view "${viewId}" update failed:`, err);
    }
  }, [pluginName, props, status, viewId]);

  const showFallback = status !== 'ready' && fallback !== undefined;
  return (
    <>
      <div
        ref={containerRef}
        data-cw-plugin-view={`${pluginName}:${viewId}`}
        className={className}
        hidden={status !== 'ready'}
      />
      {showFallback && fallback}
      {status === 'failed' && fallback === undefined && (
        <div className="px-2 py-1 text-[12px] text-red-600 dark:text-red-400">
          {t('common:misc.pluginLoadFailed', { error: error ?? '' })}
        </div>
      )}
    </>
  );
}

/** Mounts one plugin view in a host slot. Failures are logged and fall back to `fallback`. */
export default function PluginViewHost<S extends PluginViewSlotName>(hostProps: PluginViewHostProps<S>) {
  const { view } = hostProps;
  return (
    <PluginViewHostInner
      key={`${view.plugin.name}@${view.plugin.version}:${view.revision}:${view.id}`}
      {...hostProps}
    />
  );
}
