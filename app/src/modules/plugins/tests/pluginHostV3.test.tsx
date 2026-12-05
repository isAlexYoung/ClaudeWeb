import { createRequire } from 'node:module';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import ExtensionCard from '@/modules/plugins/ExtensionCard';
import PluginDetailsDialog from '@/modules/plugins/PluginDetailsDialog';
import { PluginsProvider, usePlugins } from '@/modules/plugins/context/PluginsContext';
import {
  DEFAULT_HOST_INFO,
  ENFORCED_PLUGIN_PERMISSIONS,
  createPluginEventBus,
  createPluginHostApi,
  createPluginStyleManager,
  getPluginPermissionState,
  handlePluginHostFrame,
} from '@/modules/plugins/pluginRuntime';
import type { Plugin, PluginHostContext, SettingsExtensionItem } from '@/shared/types';

const basePlugin: Plugin = {
  name: 'demo',
  displayName: 'Demo',
  version: '1.0.0',
  description: 'Demo plugin',
  author: 'someone',
  icon: '',
  type: 'module',
  slot: 'overlay',
  slots: ['overlay'],
  compatible: true,
  entry: 'index.js',
  server: null,
  permissions: ['storage:server', 'media'],
  grantedPermissions: [],
  pendingPermissions: ['storage:server'],
  enabled: true,
  serverRunning: false,
  dirName: 'demo',
  repoUrl: null,
};

const context: PluginHostContext = {
  theme: 'light', themeMode: 'light', locale: 'en', route: 'workspace',
  project: null, session: null, reducedMotion: false, isMobile: false,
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

describe('Plugin Host v3 frontend', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the browser copy of the contract in sync with the SDK contract', () => {
    // The SDK contract is checked against the server contract by a server test.
    const sdkContract = createRequire(import.meta.url)(
      path.resolve(process.cwd(), '../packages/plugin-sdk/contract.cjs'),
    ) as {
      PLUGIN_API_VERSION: number;
      HOST_CAPABILITIES: readonly string[];
      PLUGIN_PERMISSIONS: Record<string, { risk: string; available: boolean }>;
    };
    expect(Object.fromEntries(ENFORCED_PLUGIN_PERMISSIONS.map(({ name, risk, available }) => [name, { risk, available }])))
      .toEqual(sdkContract.PLUGIN_PERMISSIONS);
    expect(DEFAULT_HOST_INFO.capabilities).toEqual([...sdkContract.HOST_CAPABILITIES]);
    expect(DEFAULT_HOST_INFO.apiVersion).toBe(sdkContract.PLUGIN_API_VERSION);
  });

  it('advertises API v3 and only exposes server storage once storage:server is granted', async () => {
    expect(DEFAULT_HOST_INFO.apiVersion).toBe(3);
    expect(DEFAULT_HOST_INFO.capabilities).toContain('storage-server-v1');

    const pending = hostApiFor(basePlugin);
    expect(pending.storage.server).toBeUndefined();
    expect(pending.permissions?.has('storage:server')).toBe(false);
    expect(pending.permissions?.pending).toEqual(['storage:server']);

    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, method: options?.method || 'GET', body: options?.body ? JSON.parse(String(options.body)) : undefined });
      if (options?.method === 'PUT' && url.endsWith('/storage/prefs/theme')) {
        const body = JSON.parse(String(options.body));
        if (body.ifRevision === 7) {
          return json({ success: false, error: { code: 'PLUGIN_STORAGE_CONFLICT', message: 'changed', details: { currentRevision: 2 } } }, 409);
        }
        return json({ key: 'prefs/theme', revision: 1, updatedAt: 1 });
      }
      if (url.endsWith('/storage/prefs/theme')) {
        return json({ key: 'prefs/theme', exists: true, value: { dark: true }, revision: 1, updatedAt: 1 });
      }
      return json({ success: true });
    }));

    const granted = hostApiFor({ ...basePlugin, grantedPermissions: ['storage:server'], pendingPermissions: [] });
    expect(granted.permissions?.has('storage:server')).toBe(true);
    expect(granted.storage.server).toBeDefined();
    await expect(granted.storage.server!.set('prefs/theme', { dark: true }, { ifRevision: 0 })).resolves.toMatchObject({ revision: 1 });
    expect(requests[0]).toEqual({ url: '/api/plugins/demo/storage/prefs/theme', method: 'PUT', body: { value: { dark: true }, ifRevision: 0 } });
    await expect(granted.storage.server!.get('prefs/theme')).resolves.toMatchObject({ value: { dark: true } });
    await expect(granted.storage.server!.set('prefs/theme', 1, { ifRevision: 7 })).rejects.toMatchObject({
      status: 409,
      code: 'PLUGIN_STORAGE_CONFLICT',
    });
  });

  it('sends plugin log lines to the server and stops after the plugin is torn down', async () => {
    const fetchMock = vi.fn(async () => json({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const host = hostApiFor(basePlugin, controller);
    host.log?.('warn', '  something odd  ');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/plugins/demo/logs');
    expect(JSON.parse(String(options.body))).toEqual({ level: 'warn', message: 'something odd' });
    controller.abort();
    host.log?.('info', 'after teardown');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('routes storage_changed frames only to the owning plugin and reloads on dev and permission changes', async () => {
    const owner = new AbortController();
    const ownerHost = hostApiFor({ ...basePlugin, grantedPermissions: ['storage:server'] }, owner);
    const otherHost = hostApiFor({ ...basePlugin, name: 'other', grantedPermissions: ['storage:server'] });
    const ownerChanges: unknown[] = [];
    const otherChanges: unknown[] = [];
    ownerHost.storage.server!.onChange((change) => ownerChanges.push(change));
    otherHost.storage.server!.onChange((change) => otherChanges.push(change));

    const actions = { refreshPlugins: vi.fn(async () => {}), reloadPlugin: vi.fn(), notify: vi.fn() };
    expect(handlePluginHostFrame({ kind: 'plugin_host', event: 'storage_changed', pluginName: 'demo', key: 'k', revision: 3, deleted: false }, actions)).toBe(true);
    expect(ownerChanges).toEqual([{ key: 'k', revision: 3, deleted: false }]);
    expect(otherChanges).toEqual([]);

    owner.abort();
    handlePluginHostFrame({ kind: 'plugin_host', event: 'storage_changed', pluginName: 'demo', key: 'k', revision: 4, deleted: true }, actions);
    expect(ownerChanges).toHaveLength(1);

    handlePluginHostFrame({ kind: 'plugin_host', event: 'dev_reload', pluginName: 'demo', scopes: ['frontend'], files: ['index.js'] }, actions);
    await waitFor(() => expect(actions.reloadPlugin).toHaveBeenCalledWith('demo'));
    expect(actions.refreshPlugins).toHaveBeenCalledTimes(1);
    expect(actions.notify).toHaveBeenCalledWith('demo', ['index.js']);

    handlePluginHostFrame({ kind: 'plugin_host', event: 'permissions_changed', pluginName: 'demo' }, actions);
    await waitFor(() => expect(actions.reloadPlugin).toHaveBeenCalledTimes(2));
    expect(actions.notify).toHaveBeenCalledTimes(1);

    expect(handlePluginHostFrame({ kind: 'stream_delta', sessionId: 's1' }, actions)).toBe(false);
  });

  it('derives pending permissions from the declared list when the server sends none', () => {
    expect(getPluginPermissionState({ permissions: ['storage:server', 'media'], grantedPermissions: undefined, pendingPermissions: undefined }))
      .toEqual({ declared: ['storage:server', 'media'], granted: [], pending: ['storage:server'] });
  });

  it('shows the pending-permission notice and development badge on the extension card', () => {
    const onDetails = vi.fn();
    const item: SettingsExtensionItem = {
      id: 'plugin:demo', kind: 'plugin', name: 'Demo', description: 'Demo plugin', enabled: true,
      source: { ...basePlugin, dev: true, devPath: '/home/me/demo' },
    };
    render(
      <ExtensionCard item={item} busy={false} canOpenPanel={false} canRemove canActivateBackground={false}
        onOpenPanel={() => {}} onRefresh={() => {}} onRemove={() => {}} onToggle={() => {}} onActivateBackground={() => {}}
        onDetails={onDetails} />,
    );
    expect(screen.getByText('Dev')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /waiting for your approval/ }));
    expect(onDetails).toHaveBeenCalledWith('permissions');
    fireEvent.click(screen.getByRole('button', { name: 'Details Demo' }));
    expect(onDetails).toHaveBeenLastCalledWith();
  });

  it('grants permissions and shows logs from the details dialog', async () => {
    let granted: string[] = [];
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      const method = options?.method || 'GET';
      requests.push({ url, method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
      if (url === '/api/plugins') {
        return json({
          plugins: [{ ...basePlugin, grantedPermissions: granted, pendingPermissions: granted.length ? [] : ['storage:server'] }],
          host: { ...DEFAULT_HOST_INFO },
        });
      }
      if (url === '/api/plugins/demo/permissions' && method === 'PUT') {
        granted = JSON.parse(String(options?.body)).granted;
        return json({ success: true, name: 'demo', permissions: { declared: basePlugin.permissions, granted, pending: [] } });
      }
      if (url.startsWith('/api/plugins/demo/logs')) {
        return json({ entries: [{ seq: 1, timestamp: Date.now(), stream: 'stderr', level: 'warn', text: 'backend warming up' }] });
      }
      return json({ success: true });
    }));

    function Harness() {
      const { plugins } = usePlugins();
      const plugin = plugins.find((candidate) => candidate.name === 'demo') ?? null;
      return <PluginDetailsDialog plugin={plugin} onClose={() => {}} />;
    }

    render(<PluginsProvider><Harness /></PluginsProvider>);

    const checkbox = await screen.findByRole('checkbox', { name: /storage:server/ });
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('media')).toBeTruthy();
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/plugins/demo/permissions' && request.method === 'PUT')).toBe(true);
    });
    expect(requests.find((request) => request.url === '/api/plugins/demo/permissions')?.body).toEqual({ granted: ['storage:server'] });
    await waitFor(() => expect((screen.getByRole('checkbox', { name: /storage:server/ }) as HTMLInputElement).checked).toBe(true));

    fireEvent.click(screen.getByRole('tab', { name: 'Logs' }));
    expect(await screen.findByText('backend warming up')).toBeTruthy();
  });
});
