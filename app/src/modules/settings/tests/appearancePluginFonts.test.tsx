import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { GlobalPluginsRunner, PluginsProvider, usePlugins } from '@/modules/plugins';
import AppearanceSettingsTab from '@/modules/settings/tabs/AppearanceSettingsTab';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { Plugin, ServerEvent } from '@/shared/types';
import { resetUserPreferences } from '@/shared/userSettings';
import { readTerminalLaunchMode, readWorkspaceFonts } from '@/shared/workspacePreferences';

vi.mock('@/shared/context/ThemeContext', () => ({
  useTheme: () => ({
    isDarkMode: false,
    themeMode: 'warm' as const,
    setThemeMode: vi.fn(),
  }),
}));

vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({
    ws: null,
    sendMessage: vi.fn(),
    isConnected: true,
    connectionStatus: 'connected' as const,
    subscribe: (_listener: (event: ServerEvent) => void) => () => {},
  }),
}));

vi.mock('@/modules/claude-desktop', () => ({
  useClaudeDesktopStatus: () => 'notInstalled',
}));

function makeFontPackPlugin(): Plugin {
  return {
    name: 'custom-serif-pack',
    displayName: 'Custom Serif Pack',
    version: '1.0.0',
    description: 'Custom font pack',
    author: 'tester',
    icon: '',
    type: 'module',
    slot: null,
    slots: [],
    fonts: [
      {
        id: 'custom-serif',
        label: 'Custom Serif',
        family: 'Custom Serif',
        targets: ['chat'],
        fallback: 'serif',
        faces: [
          { src: 'fonts/custom-serif-regular.woff2', weight: '400', style: 'normal', display: 'swap' },
        ],
      },
      {
        id: 'custom-sans',
        label: 'Custom Sans',
        family: 'Custom Sans',
        targets: ['ui', 'chat'],
        fallback: 'sans-serif',
        faces: [
          { src: 'fonts/custom-sans-regular.woff2', weight: '400', style: 'normal', display: 'swap' },
        ],
      },
    ],
    compatible: true,
    entry: null,
    server: null,
    permissions: [],
    enabled: true,
    serverRunning: false,
    dirName: 'custom-serif-pack',
    repoUrl: null,
  };
}

function PluginsController({ onReady }: { onReady: (ctx: ReturnType<typeof usePlugins>) => void }) {
  const ctx = usePlugins();
  onReady(ctx);
  return null;
}

describe('AppearanceSettingsTab plugin fonts integration', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en');
  });

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetUserPreferences();
    document.documentElement.style.removeProperty('--workspace-ui-font');
    document.documentElement.style.removeProperty('--workspace-chat-font');
  });

  afterEach(() => {
    resetUserPreferences();
    document.documentElement.style.removeProperty('--workspace-ui-font');
    document.documentElement.style.removeProperty('--workspace-chat-font');
    vi.unstubAllGlobals();
  });

  it('shows enabled plugin fonts in target dropdowns, persists selection, and falls back cleanly on disable', async () => {
    let currentPlugins: Plugin[] = [makeFontPackPlugin()];

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/plugins') {
        return new Response(
          JSON.stringify({
            plugins: currentPlugins.map((p) => ({ ...p })),
            host: {
              version: '2.3.18',
              apiVersion: 2,
              capabilities: ['fonts-v1'],
              activeBackgroundPlugin: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/enable')) {
        currentPlugins = currentPlugins.map((p) => ({ ...p, enabled: false }));
        return new Response(JSON.stringify({ success: true, enabled: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'font/woff2' },
      });
    }));

    let pluginsApi: ReturnType<typeof usePlugins> | null = null;

    render(
      <UiPreferencesProvider>
        <PluginsProvider>
          <PluginsController onReady={(ctx) => { pluginsApi = ctx; }} />
          <GlobalPluginsRunner />
          <AppearanceSettingsTab
            projectSortOrder="name"
            onProjectSortOrderChange={vi.fn()}
            codeEditorSettings={{
              wordWrap: false,
              showMinimap: false,
              lineNumbers: true,
              fontSize: '14',
            }}
            onCodeEditorWordWrapChange={vi.fn()}
            onCodeEditorShowMinimapChange={vi.fn()}
            onCodeEditorLineNumbersChange={vi.fn()}
            onCodeEditorFontSizeChange={vi.fn()}
          />
        </PluginsProvider>
      </UiPreferencesProvider>,
    );

    // The dropdowns are menus: open one to read its choices, then close it with Escape.
    const fieldNamed = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label} `) });
    const choicesOf = (label: string) => {
      fireEvent.click(fieldNamed(label));
      const choices = screen.getAllByRole('menuitemradio').map((option) => option.textContent);
      fireEvent.keyDown(window, { key: 'Escape' });
      return choices;
    };

    // Terminal launch mode defaults to Claude Code CLI and updates via MenuSelect.
    expect(fieldNamed('Terminal launch mode').textContent).toContain('Claude Code CLI');
    expect(choicesOf('Terminal launch mode')).toEqual(['Claude Code CLI', 'bash']);
    fireEvent.click(fieldNamed('Terminal launch mode'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'bash' }));
    expect(readTerminalLaunchMode()).toBe('bash');
    expect(fieldNamed('Terminal launch mode').textContent).toContain('bash');

    await waitFor(() => {
      const chatChoices = choicesOf('Response font');
      expect(chatChoices).toContain('Custom Serif');
      expect(chatChoices).toContain('Custom Sans');
    });

    // `custom-serif` targets `chat` only, so it must not appear in Interface font.
    const uiChoices = choicesOf('Interface font');
    expect(uiChoices).toContain('Custom Sans');
    expect(uiChoices).not.toContain('Custom Serif');

    // Plugin fonts are listed under their own heading, like the old <optgroup>.
    fireEvent.click(fieldNamed('Response font'));
    expect(screen.getByText(i18n.t('appearanceSettings.fonts.pluginGroup', { ns: 'settings', defaultValue: 'Plugin fonts' }))).toBeTruthy();

    // Selecting a plugin font persists the namespaced ID and applies the CSS variable.
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Custom Serif' }));
    expect(readWorkspaceFonts().chatFont).toBe('plugin:custom-serif-pack:custom-serif');
    expect(fieldNamed('Response font').textContent).toContain('Custom Serif');

    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--workspace-chat-font')).toBe(
        '"Custom Serif", var(--workspace-cjk-sans), Georgia, serif',
      );
    });

    // Disabling the plugin removes the option, clears CSS override, and falls back the select value cleanly.
    await act(async () => {
      await pluginsApi?.togglePlugin('custom-serif-pack', false);
    });

    const serifLabel = i18n.t('appearanceSettings.fonts.chat.serif', { ns: 'settings' });
    await waitFor(() => {
      expect(fieldNamed('Response font').textContent).toContain(serifLabel);
      expect(choicesOf('Response font')).not.toContain('Custom Serif');
      expect(document.documentElement.style.getPropertyValue('--workspace-chat-font')).toBe('');
    });
  });
});
