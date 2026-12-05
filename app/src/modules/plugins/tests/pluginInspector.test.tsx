import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import PluginDetailsDialog from '@/modules/plugins/PluginDetailsDialog';
import { PluginsProvider, usePlugins } from '@/modules/plugins/context/PluginsContext';
import { keyedViewConflict } from '@/modules/plugins/contributions/keyedViews';
import { listMountedViews, registerMountedView } from '@/modules/plugins/contributions/mountedViews';
import { DEFAULT_HOST_INFO } from '@/modules/plugins/pluginRuntime';
import type { Plugin, PluginViewContribution } from '@/shared/types';

function fence(id: string, key: string, order = 100): PluginViewContribution {
  return { id, slot: 'markdown.fence', key, order, title: id, icon: null, when: null };
}

function pluginNamed(name: string, overrides: Partial<Plugin> = {}): Plugin {
  return {
    name,
    displayName: name[0].toUpperCase() + name.slice(1),
    version: '1.0.0',
    description: '',
    author: '',
    icon: '',
    type: 'module',
    slot: 'overlay',
    slots: [],
    compatible: true,
    entry: 'index.js',
    server: null,
    permissions: [],
    grantedPermissions: [],
    pendingPermissions: [],
    enabled: true,
    serverRunning: false,
    dirName: name,
    repoUrl: null,
    ...overrides,
  };
}

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function withContributions(name: string, views: PluginViewContribution[], overrides: Partial<Plugin> = {}): Plugin {
  return pluginNamed(name, { contributes: { views, commands: [], keybindings: [], themes: [] }, ...overrides });
}

describe('keyed view conflicts', () => {
  it('reports the other plugins on the same key and which view the slot uses', () => {
    const alpha = withContributions('alpha', [fence('chart', 'Mermaid', 50)]);
    const beta = withContributions('beta', [fence('diagram', 'mermaid')]);
    const off = withContributions('off', [fence('x', 'mermaid', 1)], { enabled: false });
    const plugins = [alpha, beta, off];

    expect(keyedViewConflict(plugins, alpha, alpha.contributes!.views[0])).toEqual({
      wins: true,
      winner: { pluginName: 'alpha', pluginLabel: 'Alpha', viewId: 'chart' },
      others: [{ pluginName: 'beta', pluginLabel: 'Beta', viewId: 'diagram' }],
    });
    expect(keyedViewConflict(plugins, beta, beta.contributes!.views[0])).toMatchObject({ wins: false, winner: { pluginName: 'alpha' } });
    // Same order: the plugin name decides.
    const gamma = withContributions('gamma', [fence('g', 'mermaid', 50)]);
    expect(keyedViewConflict([alpha, gamma], gamma, gamma.contributes!.views[0])?.wins).toBe(false);
    // A hidden view takes part in nothing.
    const hiddenBeta = { ...beta, hiddenViews: ['diagram'] };
    expect(keyedViewConflict([alpha, hiddenBeta], alpha, alpha.contributes!.views[0])).toBeNull();
    expect(keyedViewConflict([alpha, withContributions('delta', [fence('d', 'dot')])], alpha, alpha.contributes!.views[0])).toBeNull();
    const panel: PluginViewContribution = { ...fence('p', 'mermaid'), slot: 'inspector.section' };
    expect(keyedViewConflict(plugins, alpha, panel)).toBeNull();
  });
});

describe('mounted plugin views', () => {
  it('lists views while they are mounted, with their state', () => {
    const before = listMountedViews().length;
    const first = registerMountedView({ slot: 'inspector.section', pluginName: 'a', viewId: 'one', status: 'loading', error: null });
    const second = registerMountedView({ slot: 'composer.dock', pluginName: 'b', viewId: 'two', status: 'loading', error: null });
    first.update({ status: 'failed', error: 'boom' });
    expect(listMountedViews().slice(before).map((view) => [view.pluginName, view.status, view.error])).toEqual([
      ['a', 'failed', 'boom'],
      ['b', 'loading', null],
    ]);
    first.remove();
    second.remove();
    expect(listMountedViews()).toHaveLength(before);
  });
});

describe('plugin details: queries, log download, key conflicts and views on the page', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows what the details dialog adds for the low-priority features', async () => {
    const quoter = withContributions('quoter', [fence('chart', 'mermaid', 10)], {
      permissions: ['claude:query'],
      grantedPermissions: ['claude:query'],
      queryUsage: { calls: 4, failures: 1, refused: 2, lastAt: null, running: 0 },
    });
    const rival = withContributions('rival', [fence('diagram', 'mermaid', 20)]);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/plugins') return json({ plugins: [quoter, rival], host: { ...DEFAULT_HOST_INFO } });
      if (url.startsWith('/api/plugins/quoter/logs')) {
        return json({ entries: [{ seq: 1, timestamp: Date.UTC(2026, 0, 2, 3, 4, 5), stream: 'host', level: 'info', text: 'claude.query (default, 5 chars)' }] });
      }
      return json({ success: true });
    }));

    function Harness() {
      const { plugins } = usePlugins();
      const plugin = plugins.find((candidate) => candidate.name === 'quoter') ?? null;
      return <PluginDetailsDialog plugin={plugin} onClose={() => {}} />;
    }
    render(<PluginsProvider><Harness /></PluginsProvider>);

    expect((await screen.findByTestId('plugin-query-usage')).textContent)
      .toBe('Since the server started: 4 calls, 1 failed, 2 over the limit');

    fireEvent.click(screen.getByRole('tab', { name: 'Contributions' }));
    expect(screen.getByTestId('plugin-view-key-conflict').textContent).toBe("Also registered by Rival; this plugin's view is used.");

    fireEvent.click(screen.getByRole('tab', { name: 'Logs' }));
    expect(await screen.findByText('claude.query (default, 5 chars)')).toBeTruthy();
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:logs'; });
    const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Download' }));
      // The object URL is revoked on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      Object.assign(URL, original);
    }
    expect(click).toHaveBeenCalledTimes(1);
    expect(await readBlob(blobs[0])).toBe('2026-01-02T03:04:05.000Z [host] [info] claude.query (default, 5 chars)\n');

    const mounted = registerMountedView({ slot: 'markdown.fence', pluginName: 'rival', viewId: 'diagram', status: 'ready', error: null });
    try {
      fireEvent.click(screen.getByRole('tab', { name: 'Inspector' }));
      await waitFor(() => expect(screen.getByTestId('plugin-inspector-on-page').textContent).toContain('rival:diagram'));
      expect(screen.getByTestId('plugin-inspector-on-page').textContent).toContain('ready');
      act(() => mounted.update({ status: 'failed', error: 'boom' }));
      expect(screen.getByTestId('plugin-inspector-on-page').textContent).toContain('failed');
    } finally {
      act(() => mounted.remove());
    }
  });
});
