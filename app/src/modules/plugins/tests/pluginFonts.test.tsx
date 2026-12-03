import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/modules/i18n';
import GlobalPluginsRunner from '@/modules/plugins/GlobalPluginsRunner';
import { PluginsProvider, usePlugins } from '@/modules/plugins/context/PluginsContext';
import {
  clearAllRuntimePluginFonts,
  clearPluginWorkspaceFontVars,
  registerRuntimePluginFont,
  resolveAvailablePluginFonts,
  unloadAllPluginFontFaces,
} from '@/modules/plugins/pluginFonts';
import { evictPluginModuleCache, getPluginSlots } from '@/modules/plugins/pluginRuntime';
import type { Plugin, ServerEvent } from '@/shared/types';
import { resetUserPreferences } from '@/shared/userSettings';
import {
  applyWorkspaceFonts,
  isPluginFontId,
  readWorkspaceFonts,
  writeWorkspaceFonts,
} from '@/shared/workspacePreferences';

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

function makeFontPackPlugin(overrides: Partial<Plugin> = {}): Plugin {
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
    ...overrides,
  };
}

function PluginsController({ onReady }: { onReady: (ctx: ReturnType<typeof usePlugins>) => void }) {
  const ctx = usePlugins();
  onReady(ctx);
  return null;
}

describe('Generic Font Plugin SDK runtime & loader (fonts-v1)', () => {
  const originalFontFace = globalThis.FontFace;
  const originalDocumentFonts = document.fonts;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetUserPreferences();
    clearAllRuntimePluginFonts();
    unloadAllPluginFontFaces();
    clearPluginWorkspaceFontVars();
    evictPluginModuleCache();
  });

  afterEach(() => {
    clearAllRuntimePluginFonts();
    unloadAllPluginFontFaces();
    clearPluginWorkspaceFontVars();
    resetUserPreferences();
    vi.unstubAllGlobals();
    if (originalFontFace) {
      globalThis.FontFace = originalFontFace;
    } else {
      delete (globalThis as { FontFace?: typeof FontFace }).FontFace;
    }
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: originalDocumentFonts,
    });
  });

  it('validates plugin font IDs, manages runtime font registrations, and keeps pure font packs slot-free', () => {
    expect(isPluginFontId('plugin:custom-serif-pack:custom-serif')).toBe(true);
    expect(isPluginFontId('comic-sans')).toBe(false);
    expect(isPluginFontId('plugin:../bad:font')).toBe(false);

    writeWorkspaceFonts({ chatFont: 'plugin:custom-serif-pack:custom-serif' });
    expect(readWorkspaceFonts()).toEqual({
      uiFont: 'inter',
      chatFont: 'plugin:custom-serif-pack:custom-serif',
    });

    document.documentElement.style.setProperty('--workspace-chat-font', '"Custom Serif", serif');
    applyWorkspaceFonts({ uiFont: 'inter', chatFont: 'plugin:custom-serif-pack:custom-serif' });
    expect(document.documentElement.style.getPropertyValue('--workspace-chat-font')).toBe('"Custom Serif", serif');

    applyWorkspaceFonts({ uiFont: 'inter', chatFont: 'serif' });
    expect(document.documentElement.style.getPropertyValue('--workspace-chat-font')).toBe('');

    const plugin = makeFontPackPlugin();
    expect(getPluginSlots(plugin)).toEqual([]);

    const unregister = registerRuntimePluginFont(plugin.name, plugin.displayName, plugin.version, {
      id: 'runtime-mono',
      label: 'Runtime Mono',
      family: 'Runtime Mono',
      targets: ['ui'],
      fallback: 'monospace',
      faces: [{ src: 'fonts/runtime-mono.woff2', weight: '400' }],
    });
    expect(resolveAvailablePluginFonts([plugin]).map((f) => f.id)).toContain('plugin:custom-serif-pack:runtime-mono');
    expect(resolveAvailablePluginFonts([plugin], { safeMode: true })).toEqual([]);

    unregister();
    expect(resolveAvailablePluginFonts([plugin]).map((f) => f.id)).not.toContain('plugin:custom-serif-pack:runtime-mono');
  });

  it('lazily fetches font faces only when selected and unloads them when the plugin is disabled', async () => {
    let currentPlugins: Plugin[] = [makeFontPackPlugin()];
    const fetchedAssetUrls: string[] = [];

    const addedFaces = new Set<unknown>();
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        add: vi.fn((face: unknown) => { addedFaces.add(face); }),
        delete: vi.fn((face: unknown) => { addedFaces.delete(face); }),
      },
    });

    const fontFaceConstructs: Array<{ family: string; descriptors?: FontFaceDescriptors }> = [];
    class FakeFontFace {
      family: string;
      descriptors?: FontFaceDescriptors;
      constructor(family: string, _source: unknown, descriptors?: FontFaceDescriptors) {
        this.family = family;
        this.descriptors = descriptors;
        fontFaceConstructs.push({ family, descriptors });
      }
      async load() {
        return this;
      }
    }
    vi.stubGlobal('FontFace', FakeFontFace);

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
      if (url.includes('/api/plugins/custom-serif-pack/assets/')) {
        fetchedAssetUrls.push(url);
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'font/woff2' },
        });
      }
      if (url.includes('/enable')) {
        currentPlugins = currentPlugins.map((p) => ({ ...p, enabled: false }));
        return new Response(JSON.stringify({ success: true, enabled: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));

    let pluginsApi: ReturnType<typeof usePlugins> | null = null;

    render(
      <PluginsProvider>
        <PluginsController onReady={(ctx) => { pluginsApi = ctx; }} />
        <GlobalPluginsRunner />
      </PluginsProvider>,
    );

    await waitFor(() => {
      expect(pluginsApi?.plugins).toHaveLength(1);
    });

    // No font asset should be downloaded before the user selects a plugin font.
    expect(fetchedAssetUrls).toEqual([]);

    act(() => {
      writeWorkspaceFonts({ chatFont: 'plugin:custom-serif-pack:custom-serif' });
    });

    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--workspace-chat-font')).toBe(
        '"Custom Serif", var(--workspace-cjk-sans), Georgia, serif',
      );
      expect(fetchedAssetUrls).toEqual([
        '/api/plugins/custom-serif-pack/assets/fonts/custom-serif-regular.woff2?v=1.0.0',
      ]);
      expect(fontFaceConstructs).toHaveLength(1);
      expect(fontFaceConstructs[0]?.family).toBe('Custom Serif');
      expect(addedFaces.size).toBe(1);
    });

    await act(async () => {
      await pluginsApi?.togglePlugin('custom-serif-pack', false);
    });

    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--workspace-chat-font')).toBe('');
      expect(addedFaces.size).toBe(0);
    });
  });
});
