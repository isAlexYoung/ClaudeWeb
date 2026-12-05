import { Check } from 'lucide-react';

import type { AvailablePluginTheme } from '@/modules/plugins/contributions/pluginThemes';
import { useAvailablePluginThemes, useSelectedPluginTheme } from '@/modules/plugins/contributions/usePluginThemes';

const SWATCH_TOKENS = ['--background', '--primary', '--accent', '--foreground'] as const;

function swatchColor(token: string, value: string | undefined): string | undefined {
  if (!value) return undefined;
  return token.startsWith('--workspace-') ? value : `hsl(${value})`;
}

/**
 * Theme variants plugins add (`contributes.themes`), shown after the built-in
 * theme cards. Picking one switches to its base theme and draws its colours over it.
 */
export default function PluginThemeCards({ onPickBase }: { onPickBase: (base: AvailablePluginTheme['base']) => void }) {
  const themes = useAvailablePluginThemes();
  const [selected, select] = useSelectedPluginTheme();
  if (themes.length === 0) return null;
  return (
    <>
      {themes.map((pluginTheme) => {
        const active = selected === pluginTheme.key;
        return (
          <button
            key={pluginTheme.key}
            type="button"
            className="workspace-theme-card"
            data-palette={pluginTheme.base}
            data-cw-plugin-theme={pluginTheme.key}
            aria-pressed={active}
            title={pluginTheme.pluginDisplayName}
            onClick={() => {
              onPickBase(pluginTheme.base);
              select(pluginTheme.key);
            }}
          >
            <span className="workspace-theme-preview" aria-hidden="true">
              <i />
              <b>
                {SWATCH_TOKENS.slice(0, 3).map((token) => (
                  <em key={token} style={{ background: swatchColor(token, pluginTheme.tokens[token]) }} />
                ))}
              </b>
              <i />
            </span>
            <span>
              {pluginTheme.label}
              {active && <Check size={15} />}
            </span>
          </button>
        );
      })}
    </>
  );
}
