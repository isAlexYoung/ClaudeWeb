import { useMemo, useSyncExternalStore } from 'react';

import { useOptionalPlugins } from '@/modules/plugins/context/PluginsContext';
import {
  getRuntimePluginFontsVersion,
  resolveAvailablePluginFonts,
  subscribeRuntimePluginFonts,
  type ResolvedPluginFont,
} from '@/modules/plugins/pluginFonts';

/**
 * Returns the live list of font options contributed by enabled, compatible plugins
 * (both manifest-declared and runtime-registered via `host.fonts.register`).
 * Safe to call outside `PluginsProvider` (returns an empty array).
 */
export function useAvailablePluginFonts(): ResolvedPluginFont[] {
  const pluginsCtx = useOptionalPlugins();
  const runtimeVersion = useSyncExternalStore(
    subscribeRuntimePluginFonts,
    getRuntimePluginFontsVersion,
    getRuntimePluginFontsVersion,
  );

  return useMemo(() => {
    void runtimeVersion;
    if (!pluginsCtx) return [];
    return resolveAvailablePluginFonts(pluginsCtx.plugins, {
      safeMode: pluginsCtx.safeMode,
      bootBlockedPlugins: pluginsCtx.bootBlockedPlugins,
    });
  }, [pluginsCtx, runtimeVersion]);
}
