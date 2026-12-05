import type { Plugin, PluginThemeContribution } from '@/shared/types';

/**
 * Plugin themes (`themes-v1`): `contributes.themes` adds theme variants to
 * Settings > Appearance, and `host.theme.override()` adjusts tokens at runtime.
 * Keep the token list in sync with server/modules/plugins/plugin-contributes.ts.
 */

export const THEME_TOKENS = [
  '--background', '--foreground', '--card', '--card-foreground', '--popover', '--popover-foreground',
  '--primary', '--primary-foreground', '--secondary', '--secondary-foreground', '--muted', '--muted-foreground',
  '--accent', '--accent-foreground', '--destructive', '--destructive-foreground', '--border', '--input', '--ring',
  '--radius', '--workspace-sidebar', '--workspace-panel', '--workspace-bubble', '--workspace-hover', '--workspace-line',
] as const;

const HSL_TRIPLET = /^-?\d{1,3}(\.\d+)?(deg)?\s+\d{1,3}(\.\d+)?%\s+\d{1,3}(\.\d+)?%$/;
const CSS_LENGTH = /^\d{1,3}(\.\d+)?(rem|px|em)$/;
const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isValidThemeTokenValue(token: string, value: string): boolean {
  if (!(THEME_TOKENS as readonly string[]).includes(token)) return false;
  if (token === '--radius') return CSS_LENGTH.test(value);
  if (token.startsWith('--workspace-')) return HEX_COLOR.test(value);
  return HSL_TRIPLET.test(value);
}

/** Keeps only known tokens with valid values, so a theme can never inject other CSS. */
export function sanitizeThemeTokens(tokens: Record<string, unknown>): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [token, raw] of Object.entries(tokens ?? {})) {
    const value = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
    if (isValidThemeTokenValue(token, value)) safe[token] = value;
  }
  return safe;
}

export function themeTokensCss(selector: string, tokens: Record<string, string>): string {
  const body = Object.entries(sanitizeThemeTokens(tokens)).map(([token, value]) => `  ${token}: ${value};`).join('\n');
  return body ? `${selector} {\n${body}\n}` : '';
}

export type AvailablePluginTheme = PluginThemeContribution & {
  /** `plugin:<plugin>:<theme>`, the value stored in the `pluginTheme` preference. */
  key: string;
  pluginName: string;
  pluginDisplayName: string;
};

export function pluginThemeKey(pluginName: string, themeId: string): string {
  return `plugin:${pluginName}:${themeId}`;
}

export function resolveAvailablePluginThemes(
  plugins: Plugin[],
  options: { safeMode: boolean; bootBlockedPlugins: ReadonlySet<string> },
): AvailablePluginTheme[] {
  if (options.safeMode) return [];
  return plugins
    .filter((plugin) => plugin.enabled && plugin.compatible !== false && !options.bootBlockedPlugins.has(plugin.name))
    .flatMap((plugin) => (plugin.contributes?.themes ?? []).map((theme) => ({
      ...theme,
      key: pluginThemeKey(plugin.name, theme.id),
      pluginName: plugin.name,
      pluginDisplayName: plugin.displayName,
    })));
}

const THEME_STYLE_ID = 'cw-plugin-theme';

/**
 * Draws the selected plugin theme over its base theme. The selector is more
 * specific than `:root[data-theme=…]`, so the plugin's tokens win, and only
 * while the attribute is set.
 */
export function applyPluginTheme(theme: AvailablePluginTheme | null): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  let style = document.getElementById(THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!theme) {
    delete root.dataset.cwPluginTheme;
    style?.remove();
    return;
  }
  if (!style) {
    style = document.createElement('style');
    style.id = THEME_STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = themeTokensCss(':root[data-theme][data-cw-plugin-theme]', theme.tokens);
  root.dataset.cwPluginTheme = theme.key;
}

/** Current values of the host tokens, as plugins see them. */
export function readThemeTokens(): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const computed = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const token of THEME_TOKENS) {
    const value = computed.getPropertyValue(token).trim();
    if (value) tokens[token] = value;
  }
  return tokens;
}
