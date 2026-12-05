import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';

import { api } from '@/shared/api';
import { executePluginCommand, registerPluginCommand, resetPluginCommands } from '@/modules/plugins/contributions/commandRegistry';
import {
  chordFromEvent,
  formatChord,
  isBuiltInChord,
  normalizeChord,
  pluginKeybindings,
  resolveChord,
  shouldIgnoreWhileTyping,
} from '@/modules/plugins/contributions/keybindings';
import {
  loadPluginLocale,
  localeChain,
  pluginDisplayName,
  resetPluginStrings,
  resolvePluginText,
  translatePlugin,
} from '@/modules/plugins/contributions/pluginI18n';
import {
  applyPluginTheme,
  resolveAvailablePluginThemes,
  sanitizeThemeTokens,
  themeTokensCss,
} from '@/modules/plugins/contributions/pluginThemes';
import PluginViewHost from '@/modules/plugins/contributions/PluginViewHost';
import type { ResolvedPluginView } from '@/modules/plugins/contributions/usePluginContributions';
import { evaluateWhen, type WhenContext } from '@/modules/plugins/contributions/when';
import type { Plugin, PluginViewImplementation } from '@/shared/types';

const pluginsValue = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/modules/plugins/context/PluginsContext', () => ({
  useOptionalPlugins: () => pluginsValue.current,
  usePlugins: () => pluginsValue.current,
}));

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<{ api: typeof api }>();
  return {
    ...actual,
    api: {
      ...actual.api,
      plugins: { ...actual.api.plugins, asset: vi.fn(), reportLog: vi.fn(async () => ({})) },
    },
  };
});

const basePlugin: Plugin = {
  name: 'pomodoro',
  displayName: '%name%',
  version: '1.0.0',
  description: '%description%',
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
  dirName: 'pomodoro',
  repoUrl: null,
  contributes: {
    views: [],
    commands: [
      { id: 'toggle', title: 'Toggle', category: null, icon: null, when: null },
      { id: 'reset', title: 'Reset', category: null, icon: null, when: 'hasProject' },
    ],
    keybindings: [{ command: 'toggle', key: 'mod+alt+p', mac: 'meta+shift+p', when: null }],
    themes: [],
  },
};

describe('when clauses', () => {
  const context: WhenContext = { isMobile: false, hasProject: true, hasSession: false, isRunning: true, themeMode: 'dark', locale: 'fa-AF' };

  it('evaluates variables, negation, precedence, parentheses and comparisons', () => {
    expect(evaluateWhen(undefined, context)).toBe(true);
    expect(evaluateWhen('hasProject && !isMobile', context)).toBe(true);
    expect(evaluateWhen('hasSession || hasProject && isRunning', context)).toBe(true);
    expect(evaluateWhen('(hasSession || hasProject) && isMobile', context)).toBe(false);
    expect(evaluateWhen('themeMode == dark', context)).toBe(true);
    expect(evaluateWhen('themeMode != dark', context)).toBe(false);
    expect(evaluateWhen('locale == fa-AF', context)).toBe(true);
  });

  it('treats anything that does not parse as false', () => {
    for (const clause of ['isAdmin', 'hasProject &&', '(hasProject', 'hasProject)', 'themeMode ==', 'hasProject; alert(1)', 'constructor']) {
      expect(evaluateWhen(clause, context)).toBe(false);
    }
  });
});

describe('plugin keybindings', () => {
  it('normalizes chords the way the server does and resolves mod per platform', () => {
    expect(normalizeChord('Shift+Cmd+Option+K')).toBe('meta+alt+shift+k');
    expect(normalizeChord('mod+mod+k')).toBeNull();
    expect(normalizeChord('hyper+k')).toBeNull();
    expect(resolveChord('mod+shift+p', true)).toBe('meta+shift+p');
    expect(resolveChord('mod+shift+p', false)).toBe('ctrl+shift+p');
    expect(formatChord('mod+alt+p', false)).toBe('Ctrl+Alt+P');
    expect(formatChord('mod+alt+p', true)).toBe('⌘⌥P');
  });

  it('recognizes built-in shortcuts on both platforms', () => {
    expect(isBuiltInChord('ctrl+k', false)).toBe(true);
    expect(isBuiltInChord('meta+k', true)).toBe(true);
    expect(isBuiltInChord('meta+k', false)).toBe(false);
    expect(isBuiltInChord('mod+alt+p', false)).toBe(false);
  });

  it('reads chords from keyboard events by physical key', () => {
    const event = new KeyboardEvent('keydown', { key: 'π', code: 'KeyP', ctrlKey: true, altKey: true });
    expect(chordFromEvent(event)).toBe('ctrl+alt+p');
    expect(chordFromEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull();
  });

  it('applies user overrides, including shortcuts for commands that ship without one', () => {
    expect(pluginKeybindings(basePlugin, false)).toEqual([
      { pluginName: 'pomodoro', command: 'toggle', chord: 'mod+alt+p', defaultChord: 'mod+alt+p', when: null, overridden: false },
    ]);
    expect(pluginKeybindings(basePlugin, true)[0]?.chord).toBe('meta+shift+p');
    const customized = { ...basePlugin, keybindingOverrides: { toggle: null, reset: 'alt+r', ghost: 'alt+g' } };
    expect(pluginKeybindings(customized, false)).toEqual([
      { pluginName: 'pomodoro', command: 'toggle', chord: null, defaultChord: 'mod+alt+p', when: null, overridden: true },
      { pluginName: 'pomodoro', command: 'reset', chord: 'alt+r', defaultChord: '', when: null, overridden: true },
    ]);
  });

  it('lets plain keys reach text fields', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    const typing = new KeyboardEvent('keydown', { key: 'p' });
    Object.defineProperty(typing, 'target', { value: input });
    expect(shouldIgnoreWhileTyping(typing, 'alt+p')).toBe(true);
    expect(shouldIgnoreWhileTyping(typing, 'ctrl+alt+p')).toBe(false);
    input.remove();
  });
});

describe('plugin language packs', () => {
  const localized = { ...basePlugin, locales: ['ar', 'en', 'zh-CN'] };
  const packs: Record<string, unknown> = {
    'locales/en.json': { meta: { displayName: 'Pomodoro' }, strings: { name: 'Pomodoro', left: '{{time}} left', task_one: 'one task', task_other: '{{count}} tasks', only: 'English only' } },
    'locales/zh-CN.json': { meta: { displayName: '番茄钟' }, strings: { name: '番茄钟', left: '剩余 {{time}}' } },
    'locales/ar.json': { strings: { name: 'بومودورو' } },
  };

  beforeEach(() => {
    resetPluginStrings();
    vi.mocked(api.plugins.asset).mockImplementation(async (_name: string, file: string) => (
      packs[file] ? new Response(JSON.stringify(packs[file])) : new Response('missing', { status: 404 })
    ));
  });

  it('falls back from region to base language to English', () => {
    expect(localeChain(['ar', 'en', 'zh-CN'], 'zh-TW')).toEqual(['zh-CN', 'en']);
    expect(localeChain(['en', 'fa'], 'fa-AF')).toEqual(['fa', 'en']);
    expect(localeChain(undefined, 'de')).toEqual([]);
  });

  it('translates manifest placeholders and runtime strings with interpolation and plurals', async () => {
    await loadPluginLocale(localized, 'zh-CN');
    expect(resolvePluginText(localized, 'zh-CN', '%name%')).toBe('番茄钟');
    expect(translatePlugin(localized, 'zh-CN', 'left', { time: '05:00' })).toBe('剩余 05:00');
    expect(translatePlugin(localized, 'zh-CN', 'only')).toBe('English only');
    expect(translatePlugin(localized, 'zh-CN', 'missing.key')).toBe('missing.key');
    expect(pluginDisplayName(localized, 'zh-CN')).toBe('番茄钟');
    await loadPluginLocale(localized, 'en');
    expect(translatePlugin(localized, 'en', 'task', { count: 1 })).toBe('one task');
    expect(translatePlugin(localized, 'en', 'task', { count: 3 })).toBe('3 tasks');
    await loadPluginLocale(localized, 'ar');
    // No meta in the Arabic pack: the display name comes from the `%name%` string instead.
    expect(pluginDisplayName({ ...localized, displayName: '%name%' }, 'ar')).toBe('Pomodoro');
    expect(resolvePluginText(localized, 'ar', '%name%')).toBe('بومودورو');
  });
});

describe('plugin themes', () => {
  afterEach(() => applyPluginTheme(null));

  it('drops unknown tokens and values that could inject CSS', () => {
    expect(sanitizeThemeTokens({
      '--background': ' 220  20% 10% ',
      '--primary': 'red; } body { display:none',
      '--workspace-panel': '#1a1f29',
      '--radius': '12px',
      'color': '#fff',
    })).toEqual({ '--background': '220 20% 10%', '--workspace-panel': '#1a1f29', '--radius': '12px' });
    expect(themeTokensCss(':root', { '--primary': 'url(x)' })).toBe('');
  });

  it('lists themes only from enabled plugins and outside safe mode', () => {
    const themed: Plugin = {
      ...basePlugin,
      name: 'dusk',
      displayName: 'Dusk',
      contributes: { views: [], commands: [], keybindings: [], themes: [{ id: 'dusk', label: 'Dusk', base: 'dark', tokens: { '--background': '0 0% 0%' } }] },
    };
    const options = { safeMode: false, bootBlockedPlugins: new Set<string>() };
    expect(resolveAvailablePluginThemes([themed], options).map((theme) => theme.key)).toEqual(['plugin:dusk:dusk']);
    expect(resolveAvailablePluginThemes([{ ...themed, enabled: false }], options)).toEqual([]);
    expect(resolveAvailablePluginThemes([themed], { ...options, safeMode: true })).toEqual([]);
    expect(resolveAvailablePluginThemes([themed], { ...options, bootBlockedPlugins: new Set(['dusk']) })).toEqual([]);

    const [theme] = resolveAvailablePluginThemes([themed], options);
    applyPluginTheme(theme!);
    expect(document.documentElement.dataset.cwPluginTheme).toBe('plugin:dusk:dusk');
    expect(document.getElementById('cw-plugin-theme')?.textContent).toContain('--background: 0 0% 0%;');
    applyPluginTheme(null);
    expect(document.documentElement.dataset.cwPluginTheme).toBeUndefined();
    expect(document.getElementById('cw-plugin-theme')).toBeNull();
  });
});

describe('plugin commands', () => {
  afterEach(() => resetPluginCommands());

  it('waits for a plugin that is still activating, then runs its handler', async () => {
    const handler = vi.fn();
    const pending = executePluginCommand('pomodoro', 'toggle', { from: 'palette' }, 1000);
    registerPluginCommand('pomodoro', 'toggle', handler);
    await pending;
    expect(handler).toHaveBeenCalledWith({ from: 'palette' });
  });

  it('fails clearly without a handler and unregisters when the plugin stops', async () => {
    await expect(executePluginCommand('pomodoro', 'nope', undefined, 10)).rejects.toThrow(/host\.commands\.register\("nope"/);
    const controller = new AbortController();
    registerPluginCommand('pomodoro', 'toggle', vi.fn(), controller.signal);
    controller.abort();
    await expect(executePluginCommand('pomodoro', 'toggle', undefined, 10)).rejects.toThrow(/no handler/);
  });
});

describe('PluginViewHost', () => {
  const view: ResolvedPluginView = {
    id: 'csv', slot: 'markdown.fence', key: 'csv', order: 100, title: 'CSV', icon: null, when: null,
    plugin: basePlugin, label: 'CSV', revision: 1,
  };
  const props = (code: string) => ({ language: 'csv', code, isStreaming: true });

  function setup(impl: PluginViewImplementation | undefined) {
    const release = vi.fn();
    const acquireSlot = vi.fn(async () => ({
      mod: { views: impl ? { csv: impl } : {} },
      hostApi: { pluginName: 'pomodoro' },
      slotSignal: new AbortController().signal,
      release,
    }));
    pluginsValue.current = {
      instanceManager: { acquireSlot },
      hostInfo: {},
      eventBus: undefined,
      notifyPlugin: vi.fn(),
      workspaceContext: { route: 'workspace', project: null, session: null },
    };
    return { acquireSlot, release };
  }

  afterEach(() => { pluginsValue.current = null; });

  it('mounts, passes later props with the container, and unmounts', async () => {
    const impl = { mount: vi.fn(), update: vi.fn(), unmount: vi.fn() };
    const { release } = setup(impl);
    const { rerender, unmount } = render(<PluginViewHost slot="markdown.fence" view={view} props={props('a')} fallback={<pre>built-in</pre>} />);
    await waitFor(() => expect(screen.queryByText('built-in')).toBeNull());
    const container = impl.mount.mock.calls[0]![0] as HTMLElement;
    expect(container.dataset.cwPluginView).toBe('pomodoro:csv');
    expect(impl.mount.mock.calls[0]![1]).toEqual(props('a'));

    const next = props('a,b');
    rerender(<PluginViewHost slot="markdown.fence" view={view} props={next} fallback={<pre>built-in</pre>} />);
    expect(impl.update).toHaveBeenCalledWith(next, container);
    unmount();
    expect(impl.unmount).toHaveBeenCalledWith(container);
    expect(release).toHaveBeenCalled();
  });

  it('delivers props that changed while mount() was still running', async () => {
    let finishMount: () => void = () => {};
    const impl = { mount: vi.fn(() => new Promise<void>((resolve) => { finishMount = resolve; })), update: vi.fn() };
    setup(impl);
    const { rerender } = render(<PluginViewHost slot="markdown.fence" view={view} props={props('a')} />);
    await waitFor(() => expect(impl.mount).toHaveBeenCalled());
    const latest = props('a\n1');
    rerender(<PluginViewHost slot="markdown.fence" view={view} props={latest} />);
    expect(impl.update).not.toHaveBeenCalled();
    await act(async () => { finishMount(); });
    await waitFor(() => expect(impl.update).toHaveBeenCalledWith(latest, expect.any(HTMLElement)));
  });

  it('keeps the built-in rendering and logs when the plugin has no such view', async () => {
    const { release } = setup(undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<PluginViewHost slot="markdown.fence" view={view} props={props('a')} fallback={<pre>built-in</pre>} />);
    await waitFor(() => expect(api.plugins.reportLog).toHaveBeenCalledWith('pomodoro', 'error', expect.stringContaining('views["csv"].mount')));
    expect(screen.getByText('built-in')).toBeTruthy();
    errorSpy.mockRestore();
    expect(release).not.toHaveBeenCalled();
  });
});
