import assert from 'node:assert/strict';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { test, vi } from 'vitest';

import type { ContextUsageDetails, McpConnectionStatus } from '@/shared/types';
import WorkspaceContextInspector from '@/modules/project-workspace/WorkspaceContextInspector';
import { WorkspaceToolsProvider } from '@/modules/project-workspace/context/WorkspaceToolsContext';
import '@/modules/i18n';

const harness = vi.hoisted(() => ({ mode: 'project', details: null as ContextUsageDetails | null, usage: { used: 100, total: 1000 }, servers: [] as McpConnectionStatus[], refresh: vi.fn() }));
vi.mock('@/modules/project-workspace/hooks/useConnectorStatus', () => ({ useConnectorStatus: () => ({ servers: harness.servers, error: false, refresh: harness.refresh }) }));
vi.mock('@/shared/context/WorkspaceExperienceContext', () => ({ useWorkspaceExperience: () => ({ contextDetails: harness.details, contextUsage: harness.usage, mode: harness.mode }) }));
vi.mock('@/shared/context/UiPreferencesContext', () => ({ useUiPreferences: () => ({ chatMcpEnabled: false }) }));
vi.mock('@/modules/file-tree', () => ({ FileTree: () => null }));
vi.mock('@/modules/standalone-shell', () => ({ StandaloneShell: () => null }));

test('Chat omits the memory section and switching back to Code restores it', () => {
  const panel = () => <WorkspaceContextInspector view="context" project={null} session={null} onBack={vi.fn()} onFileOpen={vi.fn()} />;
  harness.mode = 'chat';
  try {
    const view = render(panel(), { wrapper: WorkspaceToolsProvider });
    assert.equal(view.queryByRole('button', { name: /Memory/ }), null);
    assert.ok(view.getByRole('button', { name: /Context/ }));
    harness.mode = 'project';
    view.rerender(panel());
    assert.ok(view.getByRole('button', { name: /Memory/ }));
  } finally {
    harness.mode = 'project';
  }
});

test('collapsed Context shows a capsule and expanded Context uses SDK categories, not billing estimates', () => {
  harness.details = { totalTokens: 320000, maxTokens: 1000000, percentage: 32,
    categories: [{ name: 'Messages', tokens: 269200, color: 'blue' }, { name: 'MCP tools', tokens: 14200, color: 'cyan' }] };
  const view = render(<WorkspaceContextInspector view="context" project={null} session={null} onBack={() => {}} onFileOpen={() => {}} />, { wrapper: WorkspaceToolsProvider });
  assert.equal((view.container.querySelector('.workspace-context-capsule b') as HTMLElement).style.width, '32%');
  fireEvent.click(view.container.querySelector('button')!);
  assert.ok(view.getByText('Messages'));
  assert.ok(view.getByText('269.2k'));
  assert.ok(view.getByText('26.9%'));
});

test('missing SDK categories retains known totals and never makes up category rows', () => {
  harness.details = null;
  const view = render(<WorkspaceContextInspector view="context" project={null} session={null} onBack={() => {}} onFileOpen={() => {}} />, { wrapper: WorkspaceToolsProvider });
  fireEvent.click(view.container.querySelector('button')!);
  assert.equal(view.container.querySelectorAll('.workspace-context-category').length, 0);
  assert.ok(view.container.querySelector('.workspace-context-unavailable'));
});

test('connectors collapse and reopen independently of the context disclosure', async () => {
  const view = render(<WorkspaceContextInspector view="context" project={null} session={null} onBack={() => {}} onFileOpen={() => {}} />, { wrapper: WorkspaceToolsProvider });
  const connectors = view.getByRole('button', { name: 'Connectors' });
  assert.equal(connectors.getAttribute('aria-expanded'), 'false');
  fireEvent.click(connectors);
  assert.equal(connectors.getAttribute('aria-expanded'), 'true');
  fireEvent.click(connectors);
  assert.equal(connectors.getAttribute('aria-expanded'), 'false');
  await waitFor(() => assert.equal(Boolean(view.container.querySelector('.workspace-connectors-disclosure')), false));
  fireEvent.click(connectors);
  assert.equal(connectors.getAttribute('aria-expanded'), 'true');
  assert.ok(view.container.querySelector('.workspace-connectors-disclosure'));
  assert.equal(view.getByRole('button', { name: /Context/ }).getAttribute('aria-expanded'), 'false');
});

test('CMCP connectors show the computer and route, with the configured name on hover', () => {
  harness.servers = [
    { name: 'cmcp-pc-cdb17040cecafd36', status: 'connected', platform: 'windows', routes: ['web'] },
    { name: 'github', status: 'idle' },
  ];
  try {
    const view = render(<WorkspaceContextInspector view="context" project={null} session={null} onBack={() => {}} onFileOpen={() => {}} />, { wrapper: WorkspaceToolsProvider });
    fireEvent.click(view.getByRole('button', { name: 'Connectors' }));
    const rows = [...view.container.querySelectorAll('.workspace-connector')];
    assert.deepEqual(rows.map((row) => row.querySelector('div')?.firstChild?.textContent), ['windows-web', 'github']);
    assert.equal(rows[0].getAttribute('title'), 'cmcp-pc-cdb17040cecafd36');
    assert.equal(rows[0].querySelector('span')?.textContent, 'W');
    assert.equal(rows[1].hasAttribute('title'), false);
    assert.equal(rows[1].querySelector('small')?.textContent, 'Not started');
  } finally {
    harness.servers = [];
  }
});

test('unknown usage keeps the capsule without a dash or a fabricated percentage', () => {
  harness.details = null;
  harness.usage = { used: 0, total: 0 };
  const view = render(<WorkspaceContextInspector view="context" project={null} session={null} onBack={() => {}} onFileOpen={() => {}} />, { wrapper: WorkspaceToolsProvider });
  assert.equal(view.container.querySelector('.workspace-context-capsule')?.textContent, '');
  assert.equal((view.container.querySelector('.workspace-context-capsule b') as HTMLElement).style.width, '0%');
});


test('double-clicking a paired connector opens its rename dialog and saves to the device id', async () => {
  const id = 'a'.repeat(16);
  const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  harness.servers = [{ name: 'cmcp-pc-' + id, label: 'windows-web-' + id, deviceId: id, status: 'connected' }];
  try {
    const view = render(<WorkspaceContextInspector view="context" project={null} session={null}
      onBack={() => {}} onFileOpen={() => {}} />, { wrapper: WorkspaceToolsProvider });
    fireEvent.click(view.getByRole('button', { name: 'Connectors' }));
    fireEvent.doubleClick(view.getByRole('button', { name: 'windows-web-' + id }));
    fireEvent.change(view.getByRole('textbox', { name: 'Device nickname' }), { target: { value: '家用' } });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    await waitFor(() => assert.equal(harness.refresh.mock.calls.length, 1));
    const request = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    assert.equal(request[0], '/api/auth/devices');
    assert.deepEqual(JSON.parse(String(request[1].body)), { op: 'rename-connector', ref: id, name: '家用' });
  } finally {
    harness.servers = [];
    harness.refresh.mockClear();
    vi.unstubAllGlobals();
  }
});
