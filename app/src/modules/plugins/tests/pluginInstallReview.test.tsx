import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { i18n } from '@/modules/i18n';
import { PluginsProvider } from '@/modules/plugins/context/PluginsContext';
import PluginSettingsTab from '@/modules/plugins/PluginSettingsTab';
import type { Plugin, PluginInstallReview } from '@/shared/types';

const REVIEW: PluginInstallReview = {
  id: 'review-7',
  expiresAt: Date.now() + 60_000,
  source: 'https://example.test/acme/notes#v1.0.0',
  plugin: {
    name: 'notes', displayName: 'Session Notes', description: 'Keeps notes per session.', version: '1.0.0', author: 'Ann', icon: 'Puzzle',
    permissions: ['storage:server', 'chat:read', 'notifications', 'net:fetch'],
    server: true, entry: true, slots: [], views: ['inspector.section'], commands: 2, themes: 0, provides: [], configFields: 1,
    agent: {
      claudePlugin: { name: 'notes', commands: ['note'], agents: ['summarizer'], skills: ['tidy'], mcpServers: [], hooks: false },
      hooks: ['PreToolUse'],
      tools: ['save_note'],
      systemPromptAppend: 'Use save_note to remember decisions.',
    },
  },
  build: { installsDependencies: true, buildScript: 'tsc -p .' },
  dependencies: [{ name: 'quote-service', range: '^1.0.0', status: 'missing', installedVersion: null }],
};

const installed: Plugin = {
  name: 'notes', displayName: 'Session Notes', version: '1.0.0', description: '', author: '', icon: '', type: 'module', slot: 'tab',
  entry: 'index.js', server: null, permissions: [], enabled: true, serverRunning: false, dirName: 'notes', repoUrl: null,
};

let requests: Array<{ url: string; method: string; body?: unknown }>;
let plugins: Plugin[];

beforeEach(async () => {
  await i18n.changeLanguage('en');
  requests = [];
  plugins = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    const method = options?.method || 'GET';
    requests.push({ url, method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
    if (url === '/api/plugins') return Response.json({ plugins });
    if (url === '/api/plugins/install/review') return Response.json(REVIEW);
    if (url === `/api/plugins/install/review/${REVIEW.id}/confirm`) {
      plugins = [installed];
      return Response.json({ success: true, plugin: { ...installed, pendingPermissions: ['chat:read'] }, reviewed: true });
    }
    return Response.json({ success: true });
  }));
});

afterEach(() => vi.unstubAllGlobals());

async function startInstall() {
  render(<PluginsProvider><PluginSettingsTab /></PluginsProvider>);
  const input = await screen.findByLabelText('Plugin git repository URL');
  fireEvent.change(input, { target: { value: 'https://example.test/acme/notes#v1.0.0' } });
  fireEvent.click(screen.getByRole('button', { name: /^Install$/ }));
  return screen.findByRole('dialog');
}

it('shows what a plugin asks for and does before installing, and grants only what stays checked', async () => {
  const dialog = await startInstall();
  expect(requests.find((request) => request.url === '/api/plugins/install/review')!.body).toEqual({
    url: 'https://example.test/acme/notes#v1.0.0', language: 'en',
  });
  expect(within(dialog).getByRole('heading', { level: 3, name: 'Install Session Notes?' })).toBeTruthy();
  expect(within(dialog).getByText('https://example.test/acme/notes#v1.0.0')).toBeTruthy();
  // The build script runs only after confirming, and says so.
  expect(within(dialog).getByTestId('plugin-review-build').textContent).toContain('tsc -p .');
  // What it changes in Claude: native commands with their prefix, agents, skills, hooks, tools and the prompt text.
  expect(within(dialog).getByText('/notes:note')).toBeTruthy();
  expect(within(dialog).getByText('summarizer')).toBeTruthy();
  expect(within(dialog).getByText('tidy')).toBeTruthy();
  expect(within(dialog).getByText('PreToolUse')).toBeTruthy();
  expect(within(dialog).getByText('save_note')).toBeTruthy();
  expect(within(dialog).getByTestId('plugin-review-prompt').textContent).toBe('Use save_note to remember decisions.');
  expect(within(dialog).getByText('quote-service')).toBeTruthy();
  // Nothing was installed yet.
  expect(requests.some((request) => request.url.endsWith('/confirm'))).toBe(false);

  // Available permissions start checked; unknown ones are only listed.
  const storage = within(dialog).getByRole('checkbox', { name: /storage:server/ }) as HTMLInputElement;
  const chat = within(dialog).getByRole('checkbox', { name: /chat:read/ }) as HTMLInputElement;
  const notifications = within(dialog).getByRole('checkbox', { name: /notifications/ }) as HTMLInputElement;
  expect(storage.checked && chat.checked && notifications.checked).toBe(true);
  expect(notifications.disabled).toBe(false);
  expect(within(dialog).getByText('net:fetch')).toBeTruthy();

  fireEvent.click(chat);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
  await waitFor(() => expect(requests.some((request) => request.url === `/api/plugins/install/review/${REVIEW.id}/confirm`)).toBe(true));
  expect(requests.find((request) => request.url.endsWith('/confirm'))!.body).toEqual({ granted: ['storage:server', 'notifications'] });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText('Session Notes')).toBeTruthy();
});

it('drops the fetched source when the user declines, without showing an error', async () => {
  const dialog = await startInstall();
  fireEvent.click(within(dialog).getAllByRole('button', { name: 'Cancel' }).at(-1)!);
  await waitFor(() => expect(requests.some((request) => request.method === 'DELETE' && request.url === `/api/plugins/install/review/${REVIEW.id}`)).toBe(true));
  expect(requests.some((request) => request.url.endsWith('/confirm'))).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  expect((screen.getByLabelText('Plugin git repository URL') as HTMLInputElement).value).toBe('https://example.test/acme/notes#v1.0.0');
});

it('installs a ticked dependency from its index after the plugin, with its own confirmation', async () => {
  const offered: PluginInstallReview = {
    ...REVIEW,
    dependencies: [{ name: 'quote-service', range: '^1.0.0', status: 'missing', installedVersion: null, offer: { indexUrl: 'https://plugins.example.test/index.json', version: '1.2.0' } }],
  };
  const service: PluginInstallReview = {
    ...REVIEW,
    id: 'review-8',
    source: 'npm:cw-quote-service@^1.0.0',
    plugin: { ...REVIEW.plugin, name: 'quote-service', displayName: 'Quote Service', permissions: [], agent: { claudePlugin: null, hooks: [], tools: [], systemPromptAppend: '' } },
    build: { installsDependencies: false, buildScript: null },
    dependencies: [],
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    const method = options?.method || 'GET';
    requests.push({ url, method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
    if (url === '/api/plugins') return Response.json({ plugins });
    if (url === '/api/plugins/install/review') return Response.json(offered);
    if (url === '/api/plugins/index/review') return Response.json(service);
    if (url === `/api/plugins/install/review/${REVIEW.id}/confirm`) {
      plugins = [installed];
      return Response.json({ success: true, plugin: installed, reviewed: true, missingDependencies: offered.dependencies });
    }
    if (url === '/api/plugins/install/review/review-8/confirm') {
      plugins = [installed, { ...installed, name: 'quote-service', displayName: 'Quote Service', dirName: 'quote-service' }];
      return Response.json({ success: true, plugin: plugins[1], reviewed: true });
    }
    return Response.json({ success: true });
  }));

  const dialog = await startInstall();
  const also = within(dialog).getByRole('checkbox', { name: 'Install 1.2.0 too (from plugins.example.test)' }) as HTMLInputElement;
  expect(also.checked).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));

  // The dependency's own confirmation follows once the plugin is in.
  expect(await screen.findByRole('heading', { level: 3, name: 'Install Quote Service?' })).toBeTruthy();
  expect(requests.find((request) => request.url === '/api/plugins/index/review')!.body).toEqual({
    name: 'quote-service', indexUrl: 'https://plugins.example.test/index.json', language: 'en',
  });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Install' }));
  await waitFor(() => expect(requests.some((request) => request.url === '/api/plugins/install/review/review-8/confirm')).toBe(true));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('warns which plugins depend on a plugin before uninstalling it, then removes it anyway', async () => {
  plugins = [
    { ...installed, name: 'quote-service', displayName: 'Quote Service', dirName: 'quote-service' },
    { ...installed, name: 'quote-board', displayName: 'Quote Board', dirName: 'quote-board', dependencies: { 'quote-service': '^1.0.0' } },
  ];
  render(<PluginsProvider><PluginSettingsTab /></PluginsProvider>);
  await screen.findByText('Quote Board');
  const uninstallButtons = screen.getAllByRole('button', { name: 'Uninstall plugin' });
  fireEvent.click(uninstallButtons[0]);
  expect((await screen.findByTestId('plugin-required-by')).textContent).toBe('Quote Board depend on this plugin and may stop working without it.');
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(requests.some((request) => request.method === 'DELETE')).toBe(true));
  expect(requests.find((request) => request.method === 'DELETE')!.url).toBe('/api/plugins/quote-service?force=1');
});
