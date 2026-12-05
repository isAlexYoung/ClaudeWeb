import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { i18n } from '@/modules/i18n';
import { PluginsProvider } from '@/modules/plugins/context/PluginsContext';
import ExtensionsSettingsPage from '@/modules/plugins/ExtensionsSettingsPage';
import PluginsPage from '@/modules/plugins/PluginsPage';
import type { Plugin, ProviderMcpServer, ProviderSkill } from '@/shared/types';

let plugins: Plugin[];
let connectors: ProviderMcpServer[];
let skills: ProviderSkill[];
let listPlugins: () => Response | Promise<Response>;
let rejectToggle = false;
let fixtureId = 0;
const plugin = (name: string, enabled = true): Plugin => ({ name, displayName: name, version: '1.0.0', description: 'Custom wallpaper and glass effects', author: '', icon: '', type: 'module', slot: 'settings', slots: ['settings'], entry: 'index.js', server: null, permissions: [], enabled, serverRunning: false, dirName: name, repoUrl: null });
const connector = (name: string, enabled = true): ProviderMcpServer => ({ provider: 'claude', name, enabled, scope: 'user', transport: 'stdio', command: '/private/python', args: ['secret-argument'], env: { SECRET: 'private-value' } });
const skill = (name: string, enabled = true): ProviderSkill => ({ provider: 'claude', name, enabled, description: 'Summarize lengthy conversations', command: `/${name}`, scope: 'user', sourcePath: `/skills/${name}/SKILL.md` });

const reviewOf = (name: string) => ({
  id: 'review-1', expiresAt: Date.now() + 60_000, source: 'https://example.test/x',
  plugin: {
    name, displayName: name, description: '', version: '1.0.0', author: '', icon: '', permissions: [], server: false, entry: true,
    slots: [], views: [], commands: 0, themes: 0, provides: [], configFields: 0,
    agent: { claudePlugin: null, hooks: [], tools: [], systemPromptAppend: '' },
  },
  build: { installsDependencies: false, buildScript: null }, dependencies: [],
});

beforeEach(async () => {
  await i18n.changeLanguage('en');
  localStorage.clear(); sessionStorage.clear(); rejectToggle = false;
  plugins = [plugin('Wallpaper'), plugin('Stats', false), plugin('claude-usage')];
  listPlugins = () => Response.json({ plugins });
  connectors = [connector('windows-pc-files'), connector('Docs', false)];
  skills = [skill('Summary'), skill('Notes', false)];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const address = new URL(String(input), 'http://localhost');
    const path = address.pathname;
    const body = options?.body ? JSON.parse(String(options.body)) : {};
    if (path === '/api/plugins') return listPlugins();
    if (path === '/api/plugins/Wallpaper' && options?.method === 'DELETE') {
      plugins = plugins.filter(item => item.name !== 'Wallpaper');
      return Response.json({ success: true });
    }
    if (path === '/api/plugins/install/review') return Response.json(reviewOf('New Plugin'));
    if (path === '/api/plugins/install/review/review-1/confirm') { plugins.push(plugin('New Plugin')); return Response.json({ success: true, plugin: plugin('New Plugin'), reviewed: true }); }
    if (path.endsWith('/mcp/servers')) {
      if (options?.method === 'POST') {
        const created = { ...connector(body.name), ...body };
        connectors.push(created);
        return Response.json({ success: true, data: { server: created } });
      }
      return Response.json({ success: true, data: { servers: address.searchParams.get('scope') === 'user' ? connectors : [] } });
    }
    if (path.endsWith('/skills/import')) { skills.push(skill('Linked Skill')); return Response.json({ success: true, data: { skills } }); }
    if (path.endsWith('/skills')) return Response.json({ success: true, data: { skills: address.searchParams.has('workspacePath') ? [] : skills } });
    if (path.endsWith('/skills/state')) {
      if (rejectToggle) return Response.json({ success: false, error: { message: 'State could not be saved' } }, { status: 500 });
      skills = skills.map(item => item.sourcePath === body.sourcePath ? { ...item, enabled: body.enabled } : item);
      return Response.json({ success: true });
    }
    if (path.endsWith('/enable')) {
      if (rejectToggle) return Response.json({ success: false, error: { message: 'State could not be saved' } }, { status: 500 });
      const name = decodeURIComponent(path.split('/').at(-2)!);
      if (path.includes('/mcp/')) connectors = connectors.map(item => item.name === name ? { ...item, enabled: body.enabled } : item);
      else plugins = plugins.map(item => item.name === name ? { ...item, enabled: body.enabled } : item);
      return Response.json({ success: true });
    }
    return Response.json({ success: true });
  }));
});
afterEach(() => vi.unstubAllGlobals());

function openPage() {
  const id = String(++fixtureId);
  return render(<PluginsProvider><ExtensionsSettingsPage currentProjects={[{ projectId: id, path: `/fixture/${id}` }]} /></PluginsProvider>);
}

it('groups three extension types in the requested order, hides config details, and filters names and descriptions', async () => {
  openPage();
  await screen.findByRole('article', { name: 'Summary' });
  const enabled = screen.getByRole('region', { name: 'Enabled' });
  expect(within(enabled).getAllByRole('article').map(card => card.dataset.extensionKind)).toEqual(['plugin', 'mcp', 'skill']);
  expect(within(screen.getByRole('region', { name: 'Disabled' })).getAllByRole('article').map(card => card.dataset.extensionKind)).toEqual(['plugin', 'mcp', 'skill']);
  expect(screen.queryByText('claude-usage')).toBeNull();
  expect(screen.queryByText(/secret-argument|private-value|private\/python/)).toBeNull();
  expect(within(screen.getByRole('article', { name: 'windows-pc-files' })).queryByRole('button', { name: 'Open Panel' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Connectors' }));
  expect(screen.getAllByRole('article').map(card => card.dataset.extensionKind)).toEqual(['mcp', 'mcp']);
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter your extensions' }), { target: { value: 'lengthy conversations' } });
  expect(screen.getAllByRole('article').every(card => card.dataset.extensionKind === 'skill')).toBe(true);
});

it('moves plugins, MCP and skills only after state is saved and retains their disabled state on reopening', async () => {
  const page = openPage();
  await screen.findByRole('article', { name: 'Summary' });
  for (const name of ['Wallpaper', 'windows-pc-files', 'Summary']) {
    fireEvent.click(screen.getByRole('switch', { name: `Enable ${name}` }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Disabled' })).getByRole('article', { name })).toBeTruthy());
  }
  page.unmount(); openPage();
  await waitFor(() => {
    expect(screen.getAllByRole('switch')).toHaveLength(6);
    expect(screen.getAllByRole('switch').every(button => button.getAttribute('aria-checked') === 'false')).toBe(true);
  });
});

it('keeps a card in its original group on a failed toggle and shows the failure', async () => {
  openPage(); await screen.findByRole('article', { name: 'Summary' });
  rejectToggle = true;
  fireEvent.click(screen.getByRole('switch', { name: 'Enable windows-pc-files' }));
  expect(await screen.findByText('State could not be saved')).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Enabled' })).getByRole('article', { name: 'windows-pc-files' })).toBeTruthy();
});

it('does not restore an uninstalled plugin when a pre-uninstall refresh finishes later', async () => {
  openPage();
  await screen.findByRole('article', { name: 'Wallpaper' });
  const staleResponse = Response.json({ plugins });
  let finishRefresh!: () => void;
  const slowRefresh = new Promise<Response>(resolve => {
    finishRefresh = () => resolve(staleResponse);
  });
  const readList = vi.fn<() => Response | Promise<Response>>(() => Response.json({ plugins })).mockImplementationOnce(() => slowRefresh);
  listPlugins = readList;

  const refresh = screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' });
  fireEvent.click(refresh);
  expect(readList).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Uninstall Wallpaper' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Uninstall' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByRole('article', { name: 'Wallpaper' })).toBeNull();

  await act(async () => { finishRefresh(); });
  await waitFor(() => expect(refresh.disabled).toBe(false));
  expect(screen.queryByRole('article', { name: 'Wallpaper' })).toBeNull();
});

it('removes the card when uninstall succeeds and the follow-up list request fails', async () => {
  openPage();
  await screen.findByRole('article', { name: 'Wallpaper' });
  listPlugins = () => Response.json({ error: { message: 'List unavailable' } }, { status: 503 });

  fireEvent.click(screen.getByRole('button', { name: 'Uninstall Wallpaper' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Uninstall' }));

  expect(await screen.findByText('List unavailable')).toBeTruthy();
  expect(screen.queryByRole('article', { name: 'Wallpaper' })).toBeNull();
  expect(screen.getByRole('article', { name: 'Stats' })).toBeTruthy();
});

it('opens installation with the plus action and returns newly installed plugins to All', async () => {
  openPage(); await screen.findByRole('article', { name: 'Summary' });
  expect(screen.queryByLabelText('Plugin git repository URL')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add extension' }));
  const input = screen.getByLabelText('Plugin git repository URL');
  fireEvent.change(input, { target: { value: 'https://example.test/new-plugin.git' } });
  fireEvent.submit(input.closest('form')!);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Install' }));
  expect(await screen.findByRole('article', { name: 'New Plugin' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
});

it('installs an HTTP connector from a link and refuses to overwrite an explicitly named connector', async () => {
  openPage(); await screen.findByRole('article', { name: 'Summary' });
  fireEvent.click(screen.getByRole('button', { name: 'Connectors' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add extension' }));
  const name = screen.getByRole('textbox', { name: 'Connector name' });
  const address = screen.getByRole('textbox', { name: 'Connector URL' });
  fireEvent.change(name, { target: { value: 'windows-pc-files' } });
  fireEvent.change(address, { target: { value: 'https://docs.example.test/mcp' } });
  fireEvent.submit(address.closest('form')!);
  expect(await screen.findByText('A connector with that name already exists. Choose another name.')).toBeTruthy();
  expect(connectors.find(item => item.name === 'windows-pc-files')?.command).toBe('/private/python');
  fireEvent.change(name, { target: { value: 'New Connector' } });
  fireEvent.submit(address.closest('form')!);
  expect(await screen.findByRole('article', { name: 'New Connector' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
});

it('installs a skill link from the dedicated page and returns it to the enabled list', async () => {
  openPage(); await screen.findByRole('article', { name: 'Summary' });
  fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add extension' }));
  const input = screen.getByRole('textbox', { name: /link/i });
  fireEvent.change(input, { target: { value: 'https://github.com/example/skills/tree/main/summary' } });
  fireEvent.submit(input.closest('form')!);
  expect(await screen.findByRole('article', { name: 'Linked Skill' })).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Enabled' })).getByRole('article', { name: 'Linked Skill' })).toBeTruthy();
});

it('reuses management in the full-size page and filters recommendations alongside installed items', async () => {
  render(<PluginsProvider><PluginsPage currentProjects={[{ projectId: String(++fixtureId), path: '/fixture/full-page' }]} menuButton={<button>Menu</button>} /></PluginsProvider>);
  await screen.findByRole('article', { name: 'Summary' });
  expect(screen.getByTestId('plugins-page')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Menu' })).toBeTruthy();
  const recommendations = screen.getByRole('region', { name: 'Most popular' });
  expect(within(recommendations).getAllByRole('article')).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
  expect(screen.queryByRole('region', { name: 'Most popular' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter your extensions' }), { target: { value: 'Gmail' } });
  expect(within(screen.getByRole('region', { name: 'Most popular' })).getAllByRole('article')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Connect Gmail' }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByRole('link', { name: 'Open Claude connectors' }).getAttribute('href')).toBe('https://claude.ai/customize/connectors');
  expect(within(dialog).getByText('/login')).toBeTruthy();
  expect(within(dialog).getByText('/mcp')).toBeTruthy();
  expect(within(dialog).getByText(/API keys/)).toBeTruthy();
  expect(connectors).toHaveLength(2);
});

it('does not show account recommendations inside the compact Settings manager', async () => {
  openPage();
  await screen.findByRole('article', { name: 'Summary' });
  expect(screen.queryByRole('region', { name: 'Most popular' })).toBeNull();
});

it('shows the shared browser indicator only while minimized and restores it from the plugin header', async () => {
  const onOpenBrowser = vi.fn();
  const projects = [{ projectId: String(++fixtureId), path: '/fixture/browser-indicator' }];
  const page = render(<PluginsProvider><PluginsPage currentProjects={projects} browserMinimized onOpenBrowser={onOpenBrowser} /></PluginsProvider>);
  await screen.findByRole('article', { name: 'Summary' });
  const button = screen.getByRole('button', { name: 'Open built-in browser' });
  expect(within(button).getByTestId('browser-running-dot')).toBeTruthy();
  fireEvent.click(button);
  expect(onOpenBrowser).toHaveBeenCalledTimes(1);
  page.rerender(<PluginsProvider><PluginsPage currentProjects={projects} browserMinimized={false} onOpenBrowser={onOpenBrowser} /></PluginsProvider>);
  expect(screen.queryByTestId('browser-running-dot')).toBeNull();
});

it('lists the skills and MCP servers a plugin adds to Claude as coming from it, and lets its prompt text be left out', async () => {
  const notes: Plugin = {
    ...plugin('notes'), displayName: 'Session Notes', slot: null, slots: [], server: 'server.cjs',
    permissions: ['claude:plugin', 'agent:tools'], grantedPermissions: ['claude:plugin'], pendingPermissions: ['agent:tools'],
    agent: {
      claudePlugin: { path: 'claude' },
      hooks: [],
      tools: [{ name: 'save_note', description: 'Saves a note' }],
      systemPromptAppend: 'Use save_note to remember decisions.',
    },
    claudeInventory: { name: 'notes-cc', commands: ['note'], agents: ['summarizer'], skills: ['tidy'], mcpServers: ['memory'], hooks: false },
    systemPromptEnabled: true,
  };
  plugins = [notes];
  const contributionUpdates: unknown[] = [];
  const baseFetch = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === '/api/plugins/notes/contributions' && options?.method === 'PUT') {
      const body = JSON.parse(String(options.body));
      contributionUpdates.push(body);
      plugins = [{ ...notes, systemPromptEnabled: body.systemPrompt }];
      return Response.json({ success: true, systemPromptEnabled: body.systemPrompt });
    }
    return baseFetch(input, options);
  }));
  openPage();

  fireEvent.click(await screen.findByRole('button', { name: 'Connectors' }));
  const memory = await screen.findByRole('article', { name: 'memory' });
  expect(within(memory).getByTestId('extension-provided-by').textContent).toBe('From the plugin Session Notes');
  // On with claude:plugin granted; the tools server waits for agent:tools.
  expect(within(memory).getByRole('switch').getAttribute('aria-checked')).toBe('true');
  expect((within(memory).getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
  const tools = screen.getByRole('article', { name: 'claudeweb-plugin-notes' });
  expect(within(tools).getByText('Tools: save_note')).toBeTruthy();
  expect(within(tools).getByRole('switch').getAttribute('aria-checked')).toBe('false');
  expect(within(memory).queryByRole('button', { name: /Remove/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
  expect(await screen.findByRole('article', { name: 'notes-cc:tidy' })).toBeTruthy();

  // The label opens the plugin's contributions, with what it adds to Claude.
  fireEvent.click(within(screen.getByRole('article', { name: 'notes-cc:tidy' })).getByTestId('extension-provided-by'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('/notes-cc:note')).toBeTruthy();
  expect(within(dialog).getByText('Needs agent:tools')).toBeTruthy();
  expect(within(dialog).getByTestId('plugin-system-prompt').textContent).toBe('Use save_note to remember decisions.');
  const include = within(dialog).getByRole('checkbox', { name: 'Add this text to the system prompt' }) as HTMLInputElement;
  expect(include.checked).toBe(true);
  fireEvent.click(include);
  await waitFor(() => expect(contributionUpdates).toEqual([{ systemPrompt: false }]));
  await waitFor(() => expect((within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Add this text to the system prompt' }) as HTMLInputElement).checked).toBe(false));
  expect(within(screen.getByRole('dialog')).getByText('Turned off')).toBeTruthy();
});

it('limits what a plugin adds to Claude to the projects the user picks', async () => {
  let notes: Plugin = {
    ...plugin('notes'), displayName: 'Session Notes', slot: null, slots: [], server: 'server.cjs',
    permissions: ['claude:plugin'], grantedPermissions: ['claude:plugin'],
    agent: { claudePlugin: { path: 'claude', scope: 'projects' }, hooks: [], tools: [], systemPromptAppend: '' },
    claudeInventory: { name: 'notes-cc', commands: [], agents: [], skills: ['tidy'], mcpServers: [], hooks: false },
    agentScope: 'projects',
    agentProjects: [],
  };
  plugins = [notes];
  const updates: unknown[] = [];
  const baseFetch = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === '/api/projects') {
      return Response.json([
        { projectId: 'a', displayName: 'Alpha', fullPath: '/work/alpha' },
        { projectId: 'b', displayName: 'Beta', fullPath: '/work/beta' },
      ]);
    }
    if (path === '/api/plugins/notes/contributions' && options?.method === 'PUT') {
      const body = JSON.parse(String(options.body));
      updates.push(body);
      notes = { ...notes, ...body };
      plugins = [notes];
      return Response.json({ success: true, ...body });
    }
    return baseFetch(input, options);
  }));
  openPage();

  fireEvent.click(await screen.findByRole('button', { name: 'Skills' }));
  fireEvent.click(within(await screen.findByRole('article', { name: 'notes-cc:tidy' })).getByTestId('extension-provided-by'));
  const dialog = await screen.findByRole('dialog');
  const scope = within(dialog).getByTestId('plugin-agent-scope');
  expect(within(scope).getByText('The plugin suggests turning it on per project.')).toBeTruthy();
  expect((within(scope).getByRole('radio', { name: 'Only the projects I pick' }) as HTMLInputElement).checked).toBe(true);
  expect(within(scope).getByText('No project picked yet, so nothing reaches Claude.')).toBeTruthy();
  // No open project is one of the picked ones, so nothing is in effect here.
  expect(within(dialog).getByText('Not on in this project')).toBeTruthy();

  fireEvent.click(await within(scope).findByRole('checkbox', { name: /Beta/ }));
  await waitFor(() => expect(updates).toEqual([{ agentProjects: ['/work/beta'] }]));
  await waitFor(() => expect((within(screen.getByTestId('plugin-agent-scope')).getByRole('checkbox', { name: /Beta/ }) as HTMLInputElement).checked).toBe(true));
  expect((within(screen.getByTestId('plugin-agent-scope')).getByRole('checkbox', { name: /Alpha/ }) as HTMLInputElement).checked).toBe(false);

  fireEvent.click(within(screen.getByTestId('plugin-agent-scope')).getByRole('radio', { name: 'Every project' }));
  await waitFor(() => expect(updates).toEqual([{ agentProjects: ['/work/beta'] }, { agentScope: 'global' }]));
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByText('In effect')).toBeTruthy());
});
