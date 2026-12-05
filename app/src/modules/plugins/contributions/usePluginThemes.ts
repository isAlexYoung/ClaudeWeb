import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { useOptionalPlugins } from '@/modules/plugins/context/PluginsContext';
import { resolvePluginText, usePluginStrings } from '@/modules/plugins/contributions/pluginI18n';
import { resolveAvailablePluginThemes, type AvailablePluginTheme } from '@/modules/plugins/contributions/pluginThemes';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

const readSelectedKey = () => readUserPreference<string | null>('pluginTheme', '') || null;

/** Theme variants enabled plugins add (`contributes.themes`), with labels in the interface language. */
export function useAvailablePluginThemes(): AvailablePluginTheme[] {
  const pluginsCtx = useOptionalPlugins();
  const { i18n } = useTranslation();
  const plugins = useMemo(() => pluginsCtx?.plugins ?? [], [pluginsCtx?.plugins]);
  const stringsVersion = usePluginStrings(plugins, i18n.language);
  return useMemo(() => {
    void stringsVersion;
    if (!pluginsCtx) return [];
    const byName = new Map(plugins.map((plugin) => [plugin.name, plugin]));
    return resolveAvailablePluginThemes(plugins, {
      safeMode: pluginsCtx.safeMode,
      bootBlockedPlugins: pluginsCtx.bootBlockedPlugins,
    }).map((theme) => {
      const plugin = byName.get(theme.pluginName)!;
      return {
        ...theme,
        label: resolvePluginText(plugin, i18n.language, theme.label),
        pluginDisplayName: resolvePluginText(plugin, i18n.language, theme.pluginDisplayName),
      };
    });
  }, [i18n.language, plugins, pluginsCtx, stringsVersion]);
}

/** The plugin theme the user picked (`plugin:<name>:<id>`), or null for a built-in theme. */
export function useSelectedPluginTheme(): [string | null, (key: string | null) => void] {
  const selected = useSyncExternalStore(subscribeToUserPreferences, readSelectedKey, readSelectedKey);
  const select = useCallback((key: string | null) => {
    writeUserPreference('pluginTheme', key ?? '');
  }, []);
  return [selected, select];
}
