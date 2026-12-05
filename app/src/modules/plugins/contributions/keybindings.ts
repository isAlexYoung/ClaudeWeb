import type { Plugin, PluginKeybindingContribution } from '@/shared/types';

const MODIFIER_ORDER = ['mod', 'ctrl', 'meta', 'alt', 'shift'];
const MODIFIERS = new Set([...MODIFIER_ORDER, 'cmd', 'option']);
const NAMED_KEYS: Record<string, string> = {
  Enter: 'enter', Escape: 'escape', ' ': 'space', Tab: 'tab', Backspace: 'backspace', Delete: 'delete',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Home: 'home', End: 'end',
  PageUp: 'pageup', PageDown: 'pagedown',
};
const CODE_KEYS: Record<string, string> = {
  Comma: 'comma', Period: 'period', Slash: 'slash', Backslash: 'backslash', Semicolon: 'semicolon',
  Quote: 'quote', Backquote: 'backquote', Minus: 'minus', Equal: 'equal',
  BracketLeft: 'bracketleft', BracketRight: 'bracketright',
};
const NAMED_KEY_VALUES = new Set([...Object.values(NAMED_KEYS), ...Object.values(CODE_KEYS)]);

/**
 * Shortcuts ClaudeWeb itself uses. Built-in shortcuts win: a plugin binding to one
 * of these never fires and Settings shows the conflict.
 */
export const BUILT_IN_CHORDS = ['mod+shift+p', 'mod+k', 'escape', 'enter', 'mod+enter', 'tab', 'shift+tab'];

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
    ?? navigator.platform
    ?? '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Same rules as the server: `mod+shift+p`, modifiers in a fixed order, one key last. */
export function normalizeChord(value: string): string | null {
  const parts = value.toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 5) return null;
  const key = parts[parts.length - 1]!;
  const modifiers = parts.slice(0, -1).map((part) => (part === 'cmd' ? 'meta' : part === 'option' ? 'alt' : part));
  if (!modifiers.every((part) => MODIFIERS.has(part)) || new Set(modifiers).size !== modifiers.length) return null;
  if (!(/^[a-z0-9]$/.test(key) || /^f([1-9]|1[0-2])$/.test(key) || NAMED_KEY_VALUES.has(key))) return null;
  return [...modifiers.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b)), key].join('+');
}

/** Resolves `mod` to the platform's command key so a chord can be compared with an event. */
export function resolveChord(chord: string, isMac: boolean): string {
  const parts = chord.split('+');
  const key = parts.pop()!;
  const modifiers = new Set(parts.map((part) => (part === 'mod' ? (isMac ? 'meta' : 'ctrl') : part)));
  return [...MODIFIER_ORDER.filter((modifier) => modifier !== 'mod' && modifiers.has(modifier)), key].join('+');
}

export function isBuiltInChord(chord: string, isMac: boolean): boolean {
  const resolved = resolveChord(chord, isMac);
  return BUILT_IN_CHORDS.some((builtIn) => resolveChord(builtIn, isMac) === resolved);
}

export function chordFromEvent(event: KeyboardEvent): string | null {
  let key: string | undefined;
  if (CODE_KEYS[event.code]) key = CODE_KEYS[event.code];
  else if (NAMED_KEYS[event.key]) key = NAMED_KEYS[event.key];
  else if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(event.key)) key = event.key.toLowerCase();
  if (!key) return null;
  const modifiers = [
    event.ctrlKey ? 'ctrl' : null,
    event.metaKey ? 'meta' : null,
    event.altKey ? 'alt' : null,
    event.shiftKey ? 'shift' : null,
  ].filter(Boolean);
  return [...modifiers, key].join('+');
}

/** Human-readable chord, e.g. `Ctrl+Shift+P` or `⌘⇧P`. */
export function formatChord(chord: string, isMac: boolean): string {
  const resolved = resolveChord(chord, isMac).split('+');
  const key = resolved.pop()!;
  const keyLabel = key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);
  if (isMac) {
    const symbols: Record<string, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', meta: '⌘' };
    return resolved.map((modifier) => symbols[modifier] ?? modifier).join('') + keyLabel;
  }
  const names: Record<string, string> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' };
  return [...resolved.map((modifier) => names[modifier] ?? modifier), keyLabel].join('+');
}

export type EffectiveKeybinding = {
  pluginName: string;
  command: string;
  /** Chord after the user's override, or null when the user turned it off. */
  chord: string | null;
  defaultChord: string;
  when: string | null;
  overridden: boolean;
};

/** The shortcut a binding uses on this platform, after the user's rebinding. */
export function effectiveKeybinding(plugin: Plugin, binding: PluginKeybindingContribution, isMac: boolean): EffectiveKeybinding {
  const defaultChord = (isMac && binding.mac) || binding.key;
  const overrides = plugin.keybindingOverrides ?? {};
  const overridden = Object.prototype.hasOwnProperty.call(overrides, binding.command);
  return {
    pluginName: plugin.name,
    command: binding.command,
    chord: overridden ? overrides[binding.command] ?? null : defaultChord,
    defaultChord,
    when: binding.when,
    overridden,
  };
}

/**
 * Every shortcut of a plugin after the user's changes: declared bindings, plus
 * shortcuts the user gave to commands that ship without one.
 */
export function pluginKeybindings(plugin: Plugin, isMac: boolean): EffectiveKeybinding[] {
  const declared = plugin.contributes?.keybindings ?? [];
  const list = declared.map((binding) => effectiveKeybinding(plugin, binding, isMac));
  const covered = new Set(declared.map((binding) => binding.command));
  const commandWhen = new Map((plugin.contributes?.commands ?? []).map((command) => [command.id, command.when]));
  for (const [command, chord] of Object.entries(plugin.keybindingOverrides ?? {})) {
    if (covered.has(command) || !commandWhen.has(command)) continue;
    list.push({ pluginName: plugin.name, command, chord: chord ?? null, defaultChord: '', when: null, overridden: true });
  }
  return list;
}

/**
 * While the user types in an input, an editor or the terminal, only chords that
 * include Ctrl or Cmd fire, so plain letters keep reaching the field.
 */
export function shouldIgnoreWhileTyping(event: KeyboardEvent, resolvedChord: string): boolean {
  const target = event.target as HTMLElement | null;
  const typing = Boolean(target && (
    target.isContentEditable
    || target.tagName === 'INPUT'
    || target.tagName === 'TEXTAREA'
    || target.tagName === 'SELECT'
    || target.closest?.('.xterm, .cm-editor, .monaco-editor')
  ));
  if (!typing) return false;
  return !/(^|\+)(ctrl|meta)\+/.test(resolvedChord);
}
