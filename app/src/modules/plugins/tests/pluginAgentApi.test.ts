import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_HOST_INFO,
  createPluginEventBus,
  createPluginHostApi,
  createPluginStyleManager,
  type PluginEventBus,
} from '@/modules/plugins/pluginRuntime';
import { registerComposerBridge } from '@/modules/plugins/composerBridge';
import type { Plugin, PluginAgentEvent, PluginHostContext } from '@/shared/types';

const context: PluginHostContext = {
  theme: 'light', themeMode: 'light', locale: 'en', route: 'workspace',
  project: null, session: null, reducedMotion: false, isMobile: false,
};

function pluginWith(granted: string[]): Plugin {
  return {
    name: 'watcher',
    displayName: 'Watcher',
    version: '1.0.0',
    description: '',
    author: '',
    icon: '',
    type: 'module',
    slot: 'overlay',
    slots: ['overlay'],
    compatible: true,
    entry: 'index.js',
    server: null,
    permissions: granted,
    grantedPermissions: granted,
    pendingPermissions: [],
    enabled: true,
    serverRunning: false,
    dirName: 'watcher',
    repoUrl: null,
  };
}

function hostFor(granted: string[], eventBus: PluginEventBus = createPluginEventBus(), controller = new AbortController()) {
  const plugin = pluginWith(granted);
  return createPluginHostApi({
    plugin,
    hostInfo: DEFAULT_HOST_INFO,
    signal: controller.signal,
    getContext: () => context,
    subscribeContext: () => () => {},
    eventBus,
    styleManager: createPluginStyleManager(plugin.name),
    allowSurface: false,
  });
}

const toolStarted: PluginAgentEvent = {
  seq: 3, timestamp: 1, sessionId: 's1', type: 'tool:started', toolId: 't1', toolName: 'Bash', input: { command: 'rm -rf /' },
};
const message: PluginAgentEvent = {
  seq: 4, timestamp: 2, sessionId: 's1', type: 'chat:message', messageId: 'm1', role: 'assistant', text: 'secret',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('plugin agent API (browser)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('delivers plugin_event frames to each plugin as its grants allow', () => {
    const bus = createPluginEventBus();
    const reader = hostFor(['chat:read'], bus);
    const blind = hostFor([], bus);
    const seen: { reader: unknown[]; blind: unknown[] } = { reader: [], blind: [] };
    reader.events.on('tool:started', (event) => seen.reader.push(event));
    reader.events.on('chat:message', (event) => seen.reader.push(event));
    blind.events.on('tool:started', (event) => seen.blind.push(event));
    blind.events.on('chat:message', (event) => seen.blind.push(event));

    bus.ingestServerEvent({ kind: 'plugin_event', type: 'plugin_event', event: toolStarted } as never, null);
    bus.ingestServerEvent({ kind: 'plugin_event', type: 'plugin_event', event: message } as never, null);
    bus.ingestServerEvent({ kind: 'plugin_event', type: 'plugin_event', event: { type: 'tool:started' } } as never, null);

    expect(seen.reader).toEqual([toolStarted, message]);
    expect(seen.blind).toEqual([{ seq: 3, timestamp: 1, sessionId: 's1', type: 'tool:started', toolId: 't1', toolName: 'Bash' }]);
  });

  it('adds sessions, chat and claude only with the matching grants', () => {
    const none = hostFor([]);
    expect(none.sessions).toBeUndefined();
    expect(none.chat).toBeUndefined();
    expect(none.claude).toBeUndefined();
    expect(typeof none.events.replay).toBe('function');
    const all = hostFor(['sessions:read', 'chat:write', 'claude:query']);
    expect(all.sessions).toBeDefined();
    expect(all.chat).toBeDefined();
    expect(all.claude).toBeDefined();
  });

  it('sends notifications through the plugin route only with the notifications grant', async () => {
    expect(hostFor([]).notifications).toBeUndefined();
    const requests: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, body: JSON.parse(String(options?.body)) });
      return json({ sent: true });
    }));
    const host = hostFor(['notifications']);
    await expect(host.notifications!.send({ title: 'Build failed', body: '3 tests failed', tag: 'ci' })).resolves.toEqual({ sent: true });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toContain('/api/plugins/watcher/notifications');
    expect(requests[0].body).toEqual({ title: 'Build failed', body: '3 tests failed', tag: 'ci' });
  });

  it('calls the plugin routes and surfaces server errors', async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, method: options?.method || 'GET', body: options?.body ? JSON.parse(String(options.body)) : undefined });
      if (url.includes('/chat/send')) {
        return json({ success: false, error: { code: 'PLUGIN_PERMISSION_DENIED', message: 'Permission "chat:write" has not been granted' } }, 403);
      }
      if (url.includes('/events')) return json({ events: [toolStarted, { junk: true }], latestSeq: 3, gap: false });
      return json({ conversations: [], total: 0, hasMore: false });
    }));
    const host = hostFor(['sessions:read', 'chat:write']);
    await host.sessions!.list({ limit: 5, status: 'all' });
    expect(requests[0].url).toBe('/api/plugins/watcher/sessions?limit=5&status=all');
    await expect(host.chat!.send('s1', 'hi', { permissionMode: 'plan' })).rejects.toMatchObject({
      status: 403,
      code: 'PLUGIN_PERMISSION_DENIED',
    });
    expect(requests[1]).toEqual({ url: '/api/plugins/watcher/chat/send', method: 'POST', body: { permissionMode: 'plan', sessionId: 's1', text: 'hi' } });
    const replay = await host.events.replay!(2);
    expect(requests[2].url).toBe('/api/plugins/watcher/events?since=2');
    expect(replay.events).toEqual([toolStarted]);
  });

  it('streams claude.query replies from server-sent events', async () => {
    const body = 'event: text\ndata: {"text":"Hel"}\n\nevent: text\ndata: {"text":"lo"}\n\nevent: done\ndata: {"text":"Hello"}\n\n';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })));
    const host = hostFor(['claude:query']);
    await expect(host.claude!.query('Say hello', { systemPrompt: 'short' })).resolves.toBe('Hello');
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/plugins/watcher/claude/query');
    expect(JSON.parse(String(init.body))).toEqual({ systemPrompt: 'short', prompt: 'Say hello' });

    vi.stubGlobal('fetch', vi.fn(async () => new Response('event: error\ndata: {"message":"overloaded"}\n\n', { status: 200 })));
    await expect(host.claude!.query('again')).rejects.toThrow('overloaded');
  });
  it('strips cron prompts from cron:changed for plugins without chat:read', () => {
    const bus = createPluginEventBus();
    const reader = hostFor(['chat:read'], bus);
    const blind = hostFor([], bus);
    const seen: { reader: unknown[]; blind: unknown[] } = { reader: [], blind: [] };
    reader.events.on('cron:changed', (event) => seen.reader.push(event));
    blind.events.on('cron:changed', (event) => seen.blind.push(event));
    const cron = { id: 'c1', kind: 'cron', schedule: '0 9 * * *', humanSchedule: 'every day at 9:00', recurring: true, nextFireAt: 5, expiresAt: null, prompt: 'Summarize', reason: 'daily' };
    const changed = { seq: 7, timestamp: 3, sessionId: 's1', type: 'cron:changed', crons: [cron] } as unknown as PluginAgentEvent;
    bus.ingestServerEvent({ kind: 'plugin_event', type: 'plugin_event', event: changed } as never, null);
    expect(seen.reader).toEqual([changed]);
    const { prompt: _prompt, reason: _reason, ...withoutContent } = cron;
    expect(seen.blind).toEqual([{ ...changed, crons: [withoutContent] }]);
  });

  it('reaches the composer on screen with chat:write, and reads it only with chat:read', async () => {
    expect(hostFor([]).composer).toBeUndefined();
    const writer = hostFor(['chat:write']);
    const reader = hostFor(['chat:read']);
    // No chat open: nothing to write to.
    await expect(writer.composer!.insert('hi')).resolves.toBe(false);
    await expect(reader.composer!.getText()).resolves.toBeNull();

    let text = 'Draft';
    const focus = vi.fn();
    const unregister = registerComposerBridge({
      sessionId: 's1',
      getText: () => text,
      insert: (value) => { text = `${text} ${value}`; },
      setText: (value) => { text = value; },
      focus,
    });
    try {
      await expect(writer.composer!.insert('more')).resolves.toBe(true);
      expect(text).toBe('Draft more');
      await expect(writer.composer!.setText('Fresh')).resolves.toBe(true);
      await expect(writer.composer!.focus()).resolves.toBe(true);
      expect(focus).toHaveBeenCalledTimes(1);
      await expect(writer.composer!.sessionId()).resolves.toBe('s1');
      await expect(reader.composer!.getText()).resolves.toBe('Fresh');
      await expect(writer.composer!.getText()).rejects.toThrow('chat:read');
      await expect(reader.composer!.setText('x')).rejects.toThrow('chat:write');
      await expect(writer.composer!.insert(42 as never)).rejects.toThrow('Expected text');
      expect(text).toBe('Fresh');
    } finally {
      unregister();
    }
    await expect(writer.composer!.focus()).resolves.toBe(false);
  });
});
