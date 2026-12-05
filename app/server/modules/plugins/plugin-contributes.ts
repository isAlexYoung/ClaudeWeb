/**
 * `manifest.contributes` (plugin API v3, UI extension points): views placed in host
 * slots, palette commands, keyboard shortcuts and zero-code theme variants.
 * The host reads these before it loads any plugin code, so it can lay out menus and
 * tabs and show them in Settings. Keep in sync with packages/plugin-sdk/contract.cjs.
 */

export const PLUGIN_VIEW_SLOTS = [
  'inspector.section',
  'sidebar.section',
  'sidebar.session.action',
  'header.action',
  'composer.action',
  'composer.dock',
  'message.action',
  'tool.view',
  'markdown.fence',
  'settings.section',
] as const;
export type PluginViewSlot = (typeof PLUGIN_VIEW_SLOTS)[number];

/** Slots whose contribution is a clickable item: the host draws it and calls the view's `run()`. */
export const PLUGIN_ACTION_SLOTS: readonly PluginViewSlot[] = [
  'sidebar.session.action',
  'header.action',
  'composer.action',
  'message.action',
];

/** Slots that pick one renderer per `key` (tool name or fence language). */
export const PLUGIN_KEYED_SLOTS: readonly PluginViewSlot[] = ['tool.view', 'markdown.fence'];

/** Variables a `when` clause may read. */
export const WHEN_VARIABLES = ['isMobile', 'hasProject', 'hasSession', 'isRunning', 'themeMode', 'locale'] as const;

/**
 * Host design tokens a plugin theme may set: HSL triplets such as `30 20% 98%`,
 * a CSS length for `--radius`, and hex colours for the `--workspace-*` surfaces.
 */
export const THEME_TOKENS = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--destructive',
  '--destructive-foreground',
  '--border',
  '--input',
  '--ring',
  '--radius',
  '--workspace-sidebar',
  '--workspace-panel',
  '--workspace-bubble',
  '--workspace-hover',
  '--workspace-line',
] as const;

export const THEME_BASES = ['warm', 'light', 'dark'] as const;

export type PluginViewContribution = {
  id: string;
  slot: PluginViewSlot;
  key: string | null;
  order: number;
  title: string;
  icon: string | null;
  when: string | null;
};

export type PluginCommandContribution = {
  id: string;
  title: string;
  category: string | null;
  icon: string | null;
  when: string | null;
};

export type PluginKeybindingContribution = {
  command: string;
  key: string;
  mac: string | null;
  when: string | null;
};

export type PluginThemeContribution = {
  id: string;
  label: string;
  base: (typeof THEME_BASES)[number];
  tokens: Record<string, string>;
};

export type PluginContributes = {
  views: PluginViewContribution[];
  commands: PluginCommandContribution[];
  keybindings: PluginKeybindingContribution[];
  themes: PluginThemeContribution[];
};

export const EMPTY_CONTRIBUTES: PluginContributes = Object.freeze({
  views: [],
  commands: [],
  keybindings: [],
  themes: [],
}) as PluginContributes;

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:+#-]{0,127}$/;
const LIMITS = { views: 32, commands: 64, keybindings: 64, themes: 8 };
const MODIFIERS = new Set(['mod', 'ctrl', 'alt', 'shift', 'meta', 'cmd', 'option']);
const NAMED_KEYS = new Set([
  'enter', 'escape', 'space', 'tab', 'backspace', 'delete', 'up', 'down', 'left', 'right',
  'home', 'end', 'pageup', 'pagedown', 'comma', 'period', 'slash', 'backslash', 'semicolon',
  'quote', 'backquote', 'minus', 'equal', 'bracketleft', 'bracketright',
]);
const HSL_TRIPLET = /^-?\d{1,3}(\.\d+)?(deg)?\s+\d{1,3}(\.\d+)?%\s+\d{1,3}(\.\d+)?%$/;
const CSS_LENGTH = /^\d{1,3}(\.\d+)?(rem|px|em)$/;
const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Whether `value` is an acceptable value for theme token `token`. */
export function isValidThemeTokenValue(token: string, value: string): boolean {
  if (token === '--radius') return CSS_LENGTH.test(value);
  if (token.startsWith('--workspace-')) return HEX_COLOR.test(value);
  return HSL_TRIPLET.test(value);
}

type Result<T> = { valid: true; value: T } | { valid: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function printable(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

function safeIconPath(value: unknown): string | null | false {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (
    trimmed.includes('..')
    || trimmed.includes('\\')
    || trimmed.startsWith('/')
    || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    || /[\x00-\x1f\x7f]/.test(trimmed)
    || trimmed.length > 200
  ) {
    return false;
  }
  return trimmed;
}

/**
 * Checks a `when` clause: identifiers from WHEN_VARIABLES, `themeMode == dark` style
 * comparisons with a bare word, `!`, `&&`, `||` and parentheses. Nothing is evaluated here.
 */
export function validateWhenClause(value: unknown): string | null | false {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 200) return false;
  const tokens = value.match(/\s*(&&|\|\||==|!=|!|\(|\)|[A-Za-z][A-Za-z0-9_-]*)\s*/g);
  if (!tokens || tokens.join('').replace(/\s+/g, '') !== value.replace(/\s+/g, '')) return false;
  let depth = 0;
  let previous: string | null = null;
  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (token === '(') depth += 1;
    if (token === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
    if (/^[A-Za-z]/.test(token) && previous !== '==' && previous !== '!=' && !(WHEN_VARIABLES as readonly string[]).includes(token)) {
      return false;
    }
    previous = token;
  }
  return depth === 0 ? value.trim() : false;
}

/** Normalizes `mod+shift+p` style shortcuts: modifiers first in a fixed order, one key last. */
export function normalizeKeyChord(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parts = value.toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 5) return null;
  const key = parts[parts.length - 1]!;
  const modifiers = parts.slice(0, -1).map((part) => (part === 'cmd' ? 'meta' : part === 'option' ? 'alt' : part));
  if (!modifiers.every((part) => MODIFIERS.has(part)) || new Set(modifiers).size !== modifiers.length) return null;
  if (!(/^[a-z0-9]$/.test(key) || /^f([1-9]|1[0-2])$/.test(key) || NAMED_KEYS.has(key))) return null;
  const order = ['mod', 'ctrl', 'meta', 'alt', 'shift'];
  return [...modifiers.sort((a, b) => order.indexOf(a) - order.indexOf(b)), key].join('+');
}

function validateViews(raw: unknown): Result<PluginViewContribution[]> {
  if (raw === undefined || raw === null) return { valid: true, value: [] };
  if (!Array.isArray(raw) || raw.length > LIMITS.views) {
    return { valid: false, error: `contributes.views must be an array of at most ${LIMITS.views} entries` };
  }
  const ids = new Set<string>();
  const views: PluginViewContribution[] = [];
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index];
    const where = `contributes.views[${index}]`;
    if (!isPlainObject(entry)) return { valid: false, error: `${where} must be an object` };
    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
      return { valid: false, error: `${where}.id must be 1-64 letters, digits, ".", "_" or "-"` };
    }
    if (ids.has(entry.id)) return { valid: false, error: `Duplicate view id "${entry.id}"` };
    ids.add(entry.id);
    if (typeof entry.slot !== 'string' || !(PLUGIN_VIEW_SLOTS as readonly string[]).includes(entry.slot)) {
      return { valid: false, error: `${where}.slot must be one of: ${PLUGIN_VIEW_SLOTS.join(', ')}` };
    }
    const slot = entry.slot as PluginViewSlot;
    let key: string | null = null;
    if (PLUGIN_KEYED_SLOTS.includes(slot)) {
      if (typeof entry.key !== 'string' || !KEY_PATTERN.test(entry.key)) {
        return { valid: false, error: `${where}.key is required for ${slot} (a tool name or fence language)` };
      }
      key = entry.key;
    }
    const title = entry.title === undefined ? entry.id : printable(entry.title, 80);
    if (!title) return { valid: false, error: `${where}.title must be 1-80 printable characters` };
    const icon = safeIconPath(entry.icon);
    if (icon === false) return { valid: false, error: `${where}.icon must be a relative path inside the plugin` };
    const when = validateWhenClause(entry.when);
    if (when === false) return { valid: false, error: `${where}.when is not a valid condition` };
    const order = typeof entry.order === 'number' && Number.isFinite(entry.order)
      ? Math.max(-10000, Math.min(10000, Math.round(entry.order)))
      : 100;
    views.push({ id: entry.id, slot, key, order, title, icon, when });
  }
  return { valid: true, value: views };
}

function validateCommands(raw: unknown): Result<PluginCommandContribution[]> {
  if (raw === undefined || raw === null) return { valid: true, value: [] };
  if (!Array.isArray(raw) || raw.length > LIMITS.commands) {
    return { valid: false, error: `contributes.commands must be an array of at most ${LIMITS.commands} entries` };
  }
  const ids = new Set<string>();
  const commands: PluginCommandContribution[] = [];
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index];
    const where = `contributes.commands[${index}]`;
    if (!isPlainObject(entry)) return { valid: false, error: `${where} must be an object` };
    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
      return { valid: false, error: `${where}.id must be 1-64 letters, digits, ".", "_" or "-"` };
    }
    if (ids.has(entry.id)) return { valid: false, error: `Duplicate command id "${entry.id}"` };
    ids.add(entry.id);
    const title = printable(entry.title, 80);
    if (!title) return { valid: false, error: `${where}.title must be 1-80 printable characters` };
    const category = entry.category === undefined ? null : printable(entry.category, 40);
    if (entry.category !== undefined && !category) return { valid: false, error: `${where}.category must be 1-40 printable characters` };
    const icon = safeIconPath(entry.icon);
    if (icon === false) return { valid: false, error: `${where}.icon must be a relative path inside the plugin` };
    const when = validateWhenClause(entry.when);
    if (when === false) return { valid: false, error: `${where}.when is not a valid condition` };
    commands.push({ id: entry.id, title, category, icon, when });
  }
  return { valid: true, value: commands };
}

function validateKeybindings(raw: unknown, commandIds: Set<string>): Result<PluginKeybindingContribution[]> {
  if (raw === undefined || raw === null) return { valid: true, value: [] };
  if (!Array.isArray(raw) || raw.length > LIMITS.keybindings) {
    return { valid: false, error: `contributes.keybindings must be an array of at most ${LIMITS.keybindings} entries` };
  }
  const bindings: PluginKeybindingContribution[] = [];
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index];
    const where = `contributes.keybindings[${index}]`;
    if (!isPlainObject(entry)) return { valid: false, error: `${where} must be an object` };
    if (typeof entry.command !== 'string' || !commandIds.has(entry.command)) {
      return { valid: false, error: `${where}.command must name a command in contributes.commands` };
    }
    const key = normalizeKeyChord(entry.key);
    if (!key) return { valid: false, error: `${where}.key must look like "mod+shift+p"` };
    let mac: string | null = null;
    if (entry.mac !== undefined) {
      mac = normalizeKeyChord(entry.mac);
      if (!mac) return { valid: false, error: `${where}.mac must look like "meta+shift+p"` };
    }
    const when = validateWhenClause(entry.when);
    if (when === false) return { valid: false, error: `${where}.when is not a valid condition` };
    bindings.push({ command: entry.command, key, mac, when });
  }
  return { valid: true, value: bindings };
}

function validateThemes(raw: unknown): Result<PluginThemeContribution[]> {
  if (raw === undefined || raw === null) return { valid: true, value: [] };
  if (!Array.isArray(raw) || raw.length > LIMITS.themes) {
    return { valid: false, error: `contributes.themes must be an array of at most ${LIMITS.themes} entries` };
  }
  const ids = new Set<string>();
  const themes: PluginThemeContribution[] = [];
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index];
    const where = `contributes.themes[${index}]`;
    if (!isPlainObject(entry)) return { valid: false, error: `${where} must be an object` };
    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
      return { valid: false, error: `${where}.id must be 1-64 letters, digits, ".", "_" or "-"` };
    }
    if (ids.has(entry.id)) return { valid: false, error: `Duplicate theme id "${entry.id}"` };
    ids.add(entry.id);
    const label = printable(entry.label, 80);
    if (!label) return { valid: false, error: `${where}.label must be 1-80 printable characters` };
    if (typeof entry.base !== 'string' || !(THEME_BASES as readonly string[]).includes(entry.base)) {
      return { valid: false, error: `${where}.base must be one of: ${THEME_BASES.join(', ')}` };
    }
    if (!isPlainObject(entry.tokens) || Object.keys(entry.tokens).length === 0) {
      return { valid: false, error: `${where}.tokens must map host tokens to values` };
    }
    const tokens: Record<string, string> = {};
    for (const [token, rawValue] of Object.entries(entry.tokens)) {
      if (!(THEME_TOKENS as readonly string[]).includes(token)) {
        return { valid: false, error: `${where}.tokens: unknown token "${token}"` };
      }
      const value = typeof rawValue === 'string' ? rawValue.trim().replace(/\s+/g, ' ') : '';
      if (!isValidThemeTokenValue(token, value)) {
        const expected = token === '--radius'
          ? 'a length such as 0.5rem'
          : token.startsWith('--workspace-') ? 'a hex colour such as #f0eee5' : 'an HSL triplet such as "30 20% 98%"';
        return { valid: false, error: `${where}.tokens["${token}"] must be ${expected}` };
      }
      tokens[token] = value;
    }
    themes.push({ id: entry.id, label, base: entry.base as PluginThemeContribution['base'], tokens });
  }
  return { valid: true, value: themes };
}

/** Validates and normalizes `manifest.contributes`. */
export function validateAndNormalizeContributes(raw: unknown): { valid: true; contributes: PluginContributes } | { valid: false; error: string } {
  if (raw === undefined || raw === null) return { valid: true, contributes: { views: [], commands: [], keybindings: [], themes: [] } };
  if (!isPlainObject(raw)) return { valid: false, error: 'contributes must be an object' };
  const views = validateViews(raw.views);
  if (!views.valid) return views;
  const commands = validateCommands(raw.commands);
  if (!commands.valid) return commands;
  const keybindings = validateKeybindings(raw.keybindings, new Set(commands.value.map((command) => command.id)));
  if (!keybindings.valid) return keybindings;
  const themes = validateThemes(raw.themes);
  if (!themes.valid) return themes;
  return {
    valid: true,
    contributes: { views: views.value, commands: commands.value, keybindings: keybindings.value, themes: themes.value },
  };
}

const LOCALE_FILE = /^([a-z]{2,3}(?:-[A-Za-z]{2,4})?)\.json$/;

/** Language codes for which a plugin ships `locales/<code>.json`. */
export function localeCodesFromFiles(fileNames: string[]): string[] {
  return [...new Set(fileNames.map((name) => LOCALE_FILE.exec(name)?.[1]).filter((code): code is string => Boolean(code)))].sort();
}
