import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useTheme } from '@/shared/context/ThemeContext';
import { PluginThemeCards, useAvailablePluginThemes, useSelectedPluginTheme } from '@/modules/plugins';
import type { ThemeMode } from '@/shared/types';

// The three palettes of the approved design, plus following the OS (the default for new users).
const THEMES: ThemeMode[] = ['system', 'warm', 'light', 'dark'];

/** Used by AppearanceSettingsTab to choose between the workspace themes. */
export default function ThemeCards() {
  const { t } = useTranslation('settings');
  const { themeMode, isDarkMode, setThemeMode } = useTheme();
  // A plugin theme draws over its base theme; picking a built-in card turns it off.
  const [selectedPluginTheme, selectPluginTheme] = useSelectedPluginTheme();
  const pluginThemes = useAvailablePluginThemes();
  // A theme whose plugin was turned off no longer applies.
  const pluginTheme = pluginThemes.some((theme) => theme.key === selectedPluginTheme) ? selectedPluginTheme : null;

  return (
    <div className="workspace-theme-cards">
      {THEMES.map((id) => {
        // "Follow system" previews whichever palette the OS currently picks.
        const palette = id === 'system' ? (isDarkMode ? 'dark' : 'light') : id;
        return (
          <button
            key={id}
            type="button"
            className="workspace-theme-card"
            data-palette={palette}
            aria-pressed={!pluginTheme && themeMode === id}
            onClick={() => { setThemeMode(id); selectPluginTheme(null); }}
          >
            <span className="workspace-theme-preview"><i /><b><em /><em /><em /></b><i /></span>
            <span>
              {t(`workspaceThemes.${id}`)}
              {!pluginTheme && themeMode === id && <Check size={15} />}
            </span>
          </button>
        );
      })}
      <PluginThemeCards onPickBase={setThemeMode} />
    </div>
  );
}
