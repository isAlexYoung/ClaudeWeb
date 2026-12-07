import { useEffect, useState } from 'react';

import {
  readUserPreference,
  subscribeToUserPreferences,
  writeUserPreference,
} from '@/shared/userSettings';

/**
 * ClaudeWeb's own appearance and profile settings, stored in `auth.db`
 * alongside the other user preferences.
 *
 * The profile is a local label for the bottom-left account button only: it is
 * never sent to Claude and has nothing to do with the Claude Desktop profile.
 */

export type BuiltinUiFont = 'inter' | 'system';
export type BuiltinChatFont = 'serif' | 'sans' | 'system';
/** Namespaced identifier for a font provided by an installed plugin: `plugin:<pluginName>:<fontId>`. */
export type PluginFontId = `plugin:${string}:${string}`;

export type UiFont = BuiltinUiFont | PluginFontId;
export type ChatFont = BuiltinChatFont | PluginFontId;

export type TerminalLaunchMode = 'claude-cli' | 'bash';

export type WorkspaceFonts = {
  uiFont: UiFont;
  chatFont: ChatFont;
};

export type WorkspaceProfile = {
  displayName: string;
  /** A small data: URL the settings page produced by downscaling the upload, or null. */
  avatar: string | null;
};

export const UI_FONTS: BuiltinUiFont[] = ['inter', 'system'];
export const CHAT_FONTS: BuiltinChatFont[] = ['serif', 'sans', 'system'];
export const TERMINAL_LAUNCH_MODES: TerminalLaunchMode[] = ['claude-cli', 'bash'];
export const DEFAULT_UI_FONT: BuiltinUiFont = 'inter';
export const DEFAULT_CHAT_FONT: BuiltinChatFont = 'serif';
export const DEFAULT_TERMINAL_LAUNCH_MODE: TerminalLaunchMode = 'claude-cli';
export const MAX_DISPLAY_NAME_LENGTH = 40;

const PLUGIN_FONT_ID_PATTERN = /^plugin:[a-zA-Z0-9_-]{1,64}:[a-zA-Z0-9_-]{1,64}$/;

/** Checks whether a stored font selection references a plugin-provided font. */
export function isPluginFontId(value: unknown): value is PluginFontId {
  return typeof value === 'string' && PLUGIN_FONT_ID_PATTERN.test(value);
}

/**
 * A stored avatar is the 160px image the settings page produced; anything far
 * larger did not come from there and is ignored rather than rendered.
 */
const MAX_AVATAR_DATA_URL_LENGTH = 400_000;

const DEFAULT_FONTS: WorkspaceFonts = { uiFont: DEFAULT_UI_FONT, chatFont: DEFAULT_CHAT_FONT };

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);

const isValidUiFont = (value: unknown): value is UiFont => (
  (UI_FONTS as readonly unknown[]).includes(value) || isPluginFontId(value)
);

const isValidChatFont = (value: unknown): value is ChatFont => (
  (CHAT_FONTS as readonly unknown[]).includes(value) || isPluginFontId(value)
);

export function readWorkspaceFonts(): WorkspaceFonts {
  const stored = readUserPreference<unknown>('workspaceFonts', null);
  const record = isRecord(stored) ? stored : {};
  return {
    uiFont: isValidUiFont(record.uiFont) ? record.uiFont : DEFAULT_FONTS.uiFont,
    chatFont: isValidChatFont(record.chatFont) ? record.chatFont : DEFAULT_FONTS.chatFont,
  };
}

export function writeWorkspaceFonts(update: Partial<WorkspaceFonts>): void {
  writeUserPreference('workspaceFonts', { ...readWorkspaceFonts(), ...update });
}

export function readWorkspaceProfile(): WorkspaceProfile {
  const stored = readUserPreference<unknown>('workspaceProfile', null);
  const record = isRecord(stored) ? stored : {};
  const displayName = typeof record.displayName === 'string'
    ? record.displayName.slice(0, MAX_DISPLAY_NAME_LENGTH)
    : '';
  const avatar = typeof record.avatar === 'string'
    && /^data:image\/(png|jpeg|webp);base64,/.test(record.avatar)
    && record.avatar.length <= MAX_AVATAR_DATA_URL_LENGTH
    ? record.avatar
    : null;
  return { displayName, avatar };
}

export function writeWorkspaceProfile(update: Partial<WorkspaceProfile>): void {
  writeUserPreference('workspaceProfile', { ...readWorkspaceProfile(), ...update });
}

export function readTerminalLaunchMode(): TerminalLaunchMode {
  const stored = readUserPreference<unknown>('terminalLaunchMode', DEFAULT_TERMINAL_LAUNCH_MODE);
  return stored === 'bash' ? 'bash' : DEFAULT_TERMINAL_LAUNCH_MODE;
}

export function writeTerminalLaunchMode(mode: TerminalLaunchMode): void {
  writeUserPreference('terminalLaunchMode', mode === 'bash' ? 'bash' : DEFAULT_TERMINAL_LAUNCH_MODE);
}

/** Re-reads a value whenever any preference changes, locally or from the server. */
function usePreferenceValue<T>(read: () => T): T {
  const [value, setValue] = useState(read);
  useEffect(() => subscribeToUserPreferences(() => setValue(read())), [read]);
  return value;
}

export const useWorkspaceFonts = (): WorkspaceFonts => usePreferenceValue(readWorkspaceFonts);
export const useWorkspaceProfile = (): WorkspaceProfile => usePreferenceValue(readWorkspaceProfile);
export const useTerminalLaunchMode = (): TerminalLaunchMode => usePreferenceValue(readTerminalLaunchMode);

/** Puts the chosen fonts on <html>, where workspace-theme.css turns them into font stacks. */
export function applyWorkspaceFonts(fonts: WorkspaceFonts): void {
  const root = document.documentElement;
  root.dataset.uiFont = fonts.uiFont;
  root.dataset.chatFont = fonts.chatFont;
  // Built-in selections rely on workspace-theme.css rules; clear any prior plugin font override immediately.
  if (!isPluginFontId(fonts.uiFont)) {
    root.style.removeProperty('--workspace-ui-font');
  }
  if (!isPluginFontId(fonts.chatFont)) {
    root.style.removeProperty('--workspace-chat-font');
  }
}
