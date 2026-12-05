import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import '@/modules/i18n';
import PluginConfigForm from '@/modules/plugins/PluginConfigForm';
import PluginDiscover from '@/modules/plugins/PluginDiscover';
import { indexText } from '@/modules/plugins/pluginIndexText';
import { PluginsProvider } from '@/modules/plugins/context/PluginsContext';
import { needsPluginService } from '@/modules/plugins/contributions/pluginServices';
import { getService, resetServiceRegistry } from '@/modules/plugins/contributions/serviceRegistry';
import {
  DEFAULT_HOST_INFO,
  createPluginEventBus,
  createPluginHostApi,
  createPluginStyleManager,
  handlePluginHostFrame,
} from '@/modules/plugins/pluginRuntime';
import type { Plugin, PluginHostContext, PluginPublicConfig, ServerEvent } from '@/shared/types';

const basePlugin: Plugin = {
  name: 'demo',
  displayName: 'Demo',
  version: '1.0.0',
  description: '',
  author: '',
  icon: '',
  type: 'module',
  slot: null,
  slots: [],
  compatible: true,
  entry: 'index.js',
  server: null,
  permissions: [],
  enabled: true,
  serverRunning: false,
  dirName: 'demo',
  repoUrl: null,
};

const context: PluginHostContext = {
  theme: 'light', themeMode: 'light', locale: 'en', route: 'workspace',
  project: null, session: null, reducedMotion: false, isMobile: false,
};

const SCHEMA: PluginPublicConfig['schema'] = {
  title: null,
  description: 'Where to send notifications.',
  fields: [
    { key: 'url', type: 'string', title: 'Webhook URL', description: null, i18n: null, required: true, secret: false, widget: null, format: 'uri' },
    { key: 'token', type: 'string', title: 'Token', description: null, i18n: null, required: true, secret: true, widget: null },
    { key: 'level', type: 'integer', title: 'Level', description: 'How loud', i18n: null, required: false, secret: false, widget: null, minimum: 0, maximum: 10, default: 3 },
    { key: 'enabled', type: 'boolean', title: 'Send', description: null, i18n: null, required: false, secret: false, widget: null, default: true },
  ],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function hostApiFor(plugin: Plugin, controller = new AbortController()) {
  return createPluginHostApi({
    plugin,
    hostInfo: DEFAULT_HOST_INFO,
    signal: controller.signal,
    getContext: () => context,
    subscribeContext: () => () => {},
    eventBus: createPluginEventBus(),
    styleManager: createPluginStyleManager(plugin.name),
    allowSurface: false,
  });
}

const frame = (fields: Record<string, unknown>) => ({ kind: 'plugin_host', ...fields }) as unknown as ServerEvent;
const noActions = { refreshPlugins: async () => {}, reloadPlugin: () => {} };

describe('plugin settings, services and discovery (API v3, phase D)', () => {
  beforeEach(() => {
    resetServiceRegistry();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shares services in the page under declared names and withdraws them when the provider stops', async () => {
    const providerStop = new AbortController();
    const provider = hostApiFor({ ...basePlugin, name: 'quotes-provider', provides: [{ name: 'quotes', version: '1.0.0', description: null, server: false, maxRequestBytes: 65536 }] }, providerStop);
    const consumer = hostApiFor({ ...basePlugin, name: 'board' });
    const seen: string[] = [];
    consumer.services!.onAvailable<{ random: () => string }>('quotes', (service, from) => seen.push(`up:${from}:${service.random()}`));
    consumer.services!.onUnavailable('quotes', () => seen.push('down'));
    const waiting = consumer.services!.whenAvailable<{ random: () => string }>('quotes');
    expect(consumer.services!.get('quotes')).toBeNull();

    expect(() => provider.services!.provide('other', {})).toThrow(/not declared/);
    expect(() => consumer.services!.provide('quotes', {})).toThrow(/not declared/);
    provider.services!.provide('quotes', { random: () => 'hi' });
    expect((await waiting).random()).toBe('hi');
    expect(consumer.services!.get<{ random: () => string }>('quotes')!.random()).toBe('hi');

    // Another plugin cannot take a name that is already provided.
    const rival = hostApiFor({ ...basePlugin, name: 'rival', provides: [{ name: 'quotes', version: '1.0.0', description: null, server: false, maxRequestBytes: 65536 }] });
    expect(() => rival.services!.provide('quotes', {})).toThrow(/already provided by plugin "quotes-provider"/);

    providerStop.abort();
    expect(getService('quotes')).toBeNull();
    expect(seen).toEqual(['up:quotes-provider:hi', 'down']);
    await expect(consumer.services!.whenAvailable('quotes', { timeoutMs: 10 })).rejects.toThrow(/in time/);
  });

  it('keeps a plugin that provides services running', () => {
    expect(needsPluginService({ ...basePlugin, provides: [{ name: 'x', version: '1.0.0', description: null, server: false, maxRequestBytes: 1 }] })).toBe(true);
    expect(needsPluginService({ ...basePlugin, entry: null, provides: [{ name: 'x', version: '1.0.0', description: null, server: true, maxRequestBytes: 1 }] })).toBe(false);
    expect(needsPluginService(basePlugin)).toBe(false);
  });

  it('host.config reads and writes the plugin\'s own settings and hears its changes only', async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, method: options?.method || 'GET', body: options?.body ? JSON.parse(String(options.body)) : undefined });
      return json({ schema: SCHEMA, values: { level: 3 }, secrets: { token: true }, missingRequired: ['url'], revision: 1, updatedAt: null });
    }));
    expect(hostApiFor(basePlugin).config).toBeUndefined();
    const stop = new AbortController();
    const host = hostApiFor({ ...basePlugin, configSchema: SCHEMA }, stop);
    expect((await host.config!.get()).secrets).toEqual({ token: true });
    await host.config!.set({ level: 4 });
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual(['GET /api/plugins/demo/config', 'PUT /api/plugins/demo/config']);
    expect(requests[1].body).toEqual({ values: { level: 4 } });

    const changes: unknown[] = [];
    host.config!.onChange((change) => changes.push(change));
    handlePluginHostFrame(frame({ event: 'config_changed', pluginName: 'other', revision: 9, keys: ['x'] }), noActions);
    handlePluginHostFrame(frame({ event: 'config_changed', pluginName: 'demo', revision: 2, keys: ['level', 7] }), noActions);
    expect(changes).toEqual([{ revision: 2, keys: ['level'] }]);
    stop.abort();
    handlePluginHostFrame(frame({ event: 'config_changed', pluginName: 'demo', revision: 3, keys: [] }), noActions);
    expect(changes).toHaveLength(1);
  });

  it('draws the settings form, never shows a secret, and saves only what changed', async () => {
    const requests: Array<{ method: string; body?: any }> = [];
    let state: PluginPublicConfig = { schema: SCHEMA, values: { url: 'https://h.test', level: 3, enabled: true }, secrets: { token: true }, missingRequired: [], revision: 1, updatedAt: null };
    vi.stubGlobal('fetch', vi.fn(async (_url: string, options?: RequestInit) => {
      const method = options?.method || 'GET';
      const body = options?.body ? JSON.parse(String(options.body)) : undefined;
      requests.push({ method, body });
      if (method === 'PUT') {
        const values = { ...state.values };
        const secrets = { ...state.secrets };
        for (const [key, value] of Object.entries(body.values as Record<string, unknown>)) {
          if (key === 'token') secrets.token = value !== null;
          else if (value === null) delete values[key];
          else values[key] = value;
        }
        state = { ...state, values, secrets, revision: state.revision + 1 };
      }
      return json(state);
    }));

    render(<PluginConfigForm plugin={{ ...basePlugin, configSchema: SCHEMA }} />);
    const level = await screen.findByLabelText(/Level/) as HTMLInputElement;
    expect(level.value).toBe('3');
    expect(screen.getByText('Where to send notifications.')).toBeTruthy();
    const token = screen.getByLabelText(/Token/) as HTMLInputElement;
    expect(token.type).toBe('password');
    expect(token.value).toBe('');
    expect(screen.getByText(/^Set ·/)).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(level, { target: { value: '7' } });
    fireEvent.click(save);
    await waitFor(() => expect(requests.some((request) => request.method === 'PUT')).toBe(true));
    expect(requests.find((request) => request.method === 'PUT')!.body).toEqual({ values: { level: 7 } });
    expect(await screen.findByText('Saved')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(2));
    expect(requests.filter((request) => request.method === 'PUT')[1].body).toEqual({ values: { token: null } });
    expect(await screen.findByText(/^Not set ·/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Token/), { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(3));
    expect(requests.filter((request) => request.method === 'PUT')[2].body).toEqual({ values: { token: 'new-secret' } });
    await waitFor(() => expect((screen.getByLabelText(/Token/) as HTMLInputElement).value).toBe(''));
  });

  it('lists index plugins, picks the interface language and installs a missing dependency', async () => {
    expect(indexText({ en: 'Board', 'zh-CN': '看板' }, 'zh-CN')).toBe('看板');
    expect(indexText({ en: 'Board', zh: '看板' }, 'zh-TW')).toBe('看板');
    expect(indexText({ en: 'Board' }, 'fr')).toBe('Board');
    const requests: Array<{ url: string; method: string; body?: any }> = [];
    let serviceInstalled = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      const method = options?.method || 'GET';
      requests.push({ url, method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
      if (url === '/api/plugins') return json({ plugins: [], host: DEFAULT_HOST_INFO });
      if (url === '/api/plugins/index/review') {
        return json({
          id: 'review-svc', expiresAt: Date.now() + 60_000, source: 'npm:svc',
          plugin: {
            name: 'service', displayName: 'Service', description: '', version: '1.1.0', author: '', icon: '', permissions: [], server: true, entry: false,
            slots: [], views: [], commands: 0, themes: 0, provides: ['quotes'], configFields: 0,
            agent: { claudePlugin: null, hooks: [], tools: [], systemPromptAppend: '' },
          },
          build: { installsDependencies: false, buildScript: null }, dependencies: [],
        });
      }
      if (url === '/api/plugins/install/review/review-svc/confirm') {
        serviceInstalled = true;
        return json({ success: true, plugin: { name: 'service', permissions: [], pendingPermissions: [] }, missingDependencies: [], reviewed: true });
      }
      if (url.startsWith('/api/plugins/index')) {
        return json({
          indexes: [{ url: 'https://one.test/i.json', name: 'One', ok: true, error: null, fetchedAt: 1, count: 2 }],
          plugins: [
            {
              name: 'board', displayName: { en: 'Board' }, description: 'Shows quotes', icon: 'https://cdn.test/board.png', source: 'https://github.com/o/r', directory: null,
              version: '1.0.0', minPluginApi: 3, permissions: [], tags: ['fun'], author: 'Ann', homepage: null, dependencies: { service: '^1.0.0' },
              indexUrl: 'https://one.test/i.json', installedVersion: null, updateAvailable: false, compatible: true,
              missingDependencies: serviceInstalled ? [] : [{ name: 'service', range: '^1.0.0', available: true }],
              commit: 'a'.repeat(40), pinned: true,
            },
            {
              name: 'service', displayName: 'Service', description: '', icon: null, source: 'npm:svc', directory: null, version: '1.1.0',
              minPluginApi: 3, permissions: [], tags: ['tools'], author: null, homepage: null, dependencies: {}, indexUrl: 'https://one.test/i.json',
              installedVersion: serviceInstalled ? '1.1.0' : null, updateAvailable: false, compatible: true, missingDependencies: [],
            },
          ],
        });
      }
      return json({ success: true });
    }));
    const onInstalled = vi.fn();
    render(<PluginsProvider><PluginDiscover onInstalled={onInstalled} /></PluginsProvider>);

    expect(await screen.findByText('Board')).toBeTruthy();
    expect(screen.getByText(/^Plugins: 2/)).toBeTruthy();
    expect(screen.getByText('Needs service ^1.0.0')).toBeTruthy();
    // Only the entry that names a commit or digest is marked pinned.
    expect(within(screen.getByText('Board').closest('li')!).getByTestId('index-plugin-pinned').textContent).toBe('Pinned');
    expect(within(screen.getByText('Service').closest('li')!).getByText('Not pinned')).toBeTruthy();
    // An https icon loads lazily without a referrer; a broken one falls back to the puzzle piece.
    const icon = within(screen.getByText('Board').closest('li')!).getByTestId('index-plugin-icon') as HTMLImageElement;
    expect(icon.getAttribute('src')).toBe('https://cdn.test/board.png');
    expect(icon.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(icon.getAttribute('loading')).toBe('lazy');
    fireEvent.error(icon);
    expect(within(screen.getByText('Board').closest('li')!).queryByTestId('index-plugin-icon')).toBeNull();
    expect(within(screen.getByText('Service').closest('li')!).queryByTestId('index-plugin-icon')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'fun' }));
    expect(screen.queryByText('Service')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'fun' }));

    fireEvent.click(screen.getByRole('button', { name: 'Install service' }));
    const dialog = await screen.findByRole('dialog');
    expect(requests.find((request) => request.url === '/api/plugins/index/review')!.body).toMatchObject({ name: 'service', indexUrl: 'https://one.test/i.json' });
    expect(within(dialog).getByText(/quotes/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(requests.some((request) => request.url === '/api/plugins/install/review/review-svc/confirm')).toBe(true));
    await waitFor(() => expect(screen.queryByText('Needs service ^1.0.0')).toBeNull());
    // Installing a dependency keeps the user in Discover to go on with the plugin that needed it.
    expect(onInstalled).not.toHaveBeenCalled();
    expect(screen.getByText('Up to date')).toBeTruthy();
  });
});
