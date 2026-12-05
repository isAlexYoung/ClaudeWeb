import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { applyAgentExtensions, emptyAgentExtensions } from '@/shared/agent-extensions.js';
import type { NormalizedMessage } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import {
  createPluginAgentBridge,
  deniedHookOutput,
  sanitizeHookOutput,
  toCallToolResult,
  zodShapeOf,
  type BridgePlugin,
} from '../plugin-agent-bridge.service.js';
import { AGENT_HOOK_EVENTS, isInsideProjects, validateAndNormalizeAgentContributions } from '../plugin-agent-contract.js';
import { createPluginChatApi, type PluginChatApiDependencies } from '../plugin-chat-api.service.js';
import { createPluginEventService, eventForPlugin, PLUGIN_AGENT_EVENT_TYPES } from '../plugin-events.service.js';
import { createPluginHostApiRouter, type PluginAccess } from '../plugin-host-api.routes.js';
import { createPluginLogService } from '../plugin-logs.service.js';
import { createPluginStorageService } from '../plugin-storage.service.js';
import { createPluginTokenService } from '../plugin-token.service.js';

// The registry binds ~/.claude-code-ui at import, so it is imported after HOME points at a fixture.
const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-agent-home-'));
const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;
const { normalizeManifestSlots, validateManifest, verifyPluginArtifacts } = await import('../plugin-registry.service.js');
process.on('exit', () => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(fixtureHome, { recursive: true, force: true });
});

const agentManifest = {
  name: 'guard',
  displayName: 'Guard',
  minPluginApi: 3,
  server: 'server.cjs',
  permissions: ['claude:plugin', 'agent:hooks', 'agent:tools'],
  claudePlugin: 'claude',
  agentHooks: [{ event: 'PreToolUse', matcher: 'Bash', onError: 'deny', timeoutMs: 1000 }],
  contributes: {
    tools: [{ name: 'lookup', description: 'Looks a word up', inputSchema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] } }],
    systemPromptAppend: '  Mention the guard.  ',
  },
};

test('agent contributions are validated, normalized and tied to permissions', () => {
  const result = validateAndNormalizeAgentContributions(agentManifest);
  assert.ok(result.valid);
  assert.deepEqual(result.agent.claudePlugin, { path: 'claude', scope: 'global' });
  assert.deepEqual(result.agent.hooks, [{ event: 'PreToolUse', matcher: 'Bash', timeoutMs: 1000, onError: 'deny' }]);
  assert.equal(result.agent.tools[0].name, 'lookup');
  assert.equal(result.agent.systemPromptAppend, 'Mention the guard.');

  const reasons = (manifest: Record<string, unknown>) => {
    const outcome = validateAndNormalizeAgentContributions(manifest);
    return outcome.valid ? '' : outcome.error;
  };
  assert.match(reasons({ ...agentManifest, permissions: ['agent:hooks', 'agent:tools'] }), /claude:plugin/);
  assert.match(reasons({ ...agentManifest, server: undefined }), /server entry/);
  assert.match(reasons({ ...agentManifest, claudePlugin: '../outside' }), /relative folder/);
  assert.match(reasons({ ...agentManifest, agentHooks: [{ event: 'Whenever' }] }), /agentHooks\[0\]\.event/);
  assert.match(reasons({ ...agentManifest, agentHooks: [{ event: 'Stop', timeoutMs: 60_000 }] }), /timeoutMs/);
  assert.match(reasons({ ...agentManifest, contributes: { tools: [{ name: 'a b', description: 'x' }] } }), /name/);
  assert.match(reasons({ ...agentManifest, contributes: { tools: [{ name: 'a', description: 'x', inputSchema: { type: 'array' } }] } }), /inputSchema/);
  assert.match(reasons({ ...agentManifest, contributes: { systemPromptAppend: 'x'.repeat(5000) } }), /4096/);
  assert.deepEqual(validateAndNormalizeAgentContributions({ name: 'x', claudePlugin: { path: './' }, permissions: ['claude:plugin'] }), {
    valid: true,
    agent: { claudePlugin: { path: '.', scope: 'global' }, hooks: [], tools: [], systemPromptAppend: '' },
  });
  const scoped = validateAndNormalizeAgentContributions({ ...agentManifest, claudePlugin: { path: 'claude', scope: 'projects' } });
  assert.ok(scoped.valid);
  assert.deepEqual(scoped.agent.claudePlugin, { path: 'claude', scope: 'projects' });
  assert.match(reasons({ ...agentManifest, claudePlugin: { path: 'claude', scope: 'everywhere' } }), /claudePlugin\.scope/);
});

test('an agent-only plugin needs no entry, gets no tab and must ship its Claude Code plugin', () => {
  assert.deepEqual(validateManifest(agentManifest), { valid: true });
  assert.deepEqual(normalizeManifestSlots(agentManifest), []);
  assert.equal(validateManifest({ ...agentManifest, permissions: [] }).valid, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-agent-artifacts-'));
  fs.writeFileSync(path.join(dir, 'server.cjs'), '');
  assert.throws(() => verifyPluginArtifacts(dir, agentManifest), /claude\/\.claude-plugin\/plugin\.json/);
  fs.mkdirSync(path.join(dir, 'claude', '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'claude', '.claude-plugin', 'plugin.json'), '{"name":"guard"}');
  assert.doesNotThrow(() => verifyPluginArtifacts(dir, agentManifest));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('project scope matches a project folder and the folders inside it', () => {
  const project = path.resolve('/work/app');
  assert.equal(isInsideProjects(project, [project]), true);
  assert.equal(isInsideProjects(path.join(project, 'src', 'lib'), [project]), true);
  assert.equal(isInsideProjects(`${project}-other`, [project]), false);
  assert.equal(isInsideProjects(path.resolve('/work'), [project]), false);
  assert.equal(isInsideProjects(null, [project]), false);
  assert.equal(isInsideProjects(project, []), false);
});

test('hook and tool results are reduced to what Claude Code accepts', () => {
  assert.deepEqual(sanitizeHookOutput('PreToolUse', {
    hookSpecificOutput: { hookEventName: 'Stop', permissionDecision: 'deny' },
    secret: 'dropped',
    systemMessage: 'careful',
  }), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }, systemMessage: 'careful' });
  assert.deepEqual(sanitizeHookOutput('Stop', 'nope'), {});
  assert.equal((deniedHookOutput('PreToolUse', 'why').hookSpecificOutput as Record<string, unknown>).permissionDecision, 'deny');
  assert.deepEqual(deniedHookOutput('UserPromptSubmit', 'why'), { decision: 'block', reason: 'why' });
  assert.deepEqual(deniedHookOutput('Stop', 'why'), {});
  assert.deepEqual(toCallToolResult('done'), { content: [{ type: 'text', text: 'done' }] });
  assert.deepEqual(toCallToolResult({ n: 1 }), { content: [{ type: 'text', text: '{"n":1}' }] });
  assert.deepEqual(toCallToolResult({ content: [{ type: 'text', text: 'x' }], isError: true }), { content: [{ type: 'text', text: 'x' }], isError: true });
  assert.deepEqual(Object.keys(zodShapeOf({ type: 'object', properties: { word: { type: 'string' } } })), ['word']);
});

test('the bridge turns granted agent contributions into SDK options and forwards calls', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-agent-bridge-'));
  fs.mkdirSync(path.join(root, 'claude', '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'claude', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(root, 'claude', '.claude-plugin', 'plugin.json'), '{"name":"guard-kit"}');
  const agent = validateAndNormalizeAgentContributions(agentManifest);
  assert.ok(agent.valid);
  const plugins: BridgePlugin[] = [
    { name: 'guard', enabled: true, grantedPermissions: ['claude:plugin', 'agent:hooks', 'agent:tools'], agent: agent.agent },
    { name: 'ungranted', enabled: true, grantedPermissions: [], agent: agent.agent },
    { name: 'disabled', enabled: false, grantedPermissions: ['claude:plugin', 'agent:hooks', 'agent:tools'], agent: agent.agent },
    // Turned on for one project only: absent from /work, present inside /work/app.
    { name: 'scoped', enabled: true, grantedPermissions: ['claude:plugin'], agent: agent.agent, agentScope: 'projects', agentProjects: [path.resolve('/work/app')] },
  ];
  const logs = createPluginLogService();
  const requests: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
  let hookReply: () => Promise<Response> = async () => new Response(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow' } }));
  const bridge = createPluginAgentBridge({
    listPlugins: () => plugins,
    getPluginDirectory: () => root,
    prepareRpc: async () => ({ port: 4567, secrets: { Token: 's3cret' } }),
    logs,
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      if (url.includes('/claude-tools/')) return new Response(JSON.stringify({ meaning: 42 }));
      return hookReply();
    }) as unknown as typeof fetch,
  });

  const extensions = bridge.collect({ sessionId: 'app-1', cwd: '/work' });
  assert.deepEqual(extensions.plugins, [{ type: 'local', path: path.join(root, 'claude') }]);
  assert.equal(extensions.systemPromptAppend, 'Mention the guard.');
  assert.deepEqual(Object.keys(extensions.mcpServers), ['claudeweb-plugin-guard']);
  assert.equal(extensions.hooks.PreToolUse.length, 1);
  assert.equal(extensions.hooks.PreToolUse[0].matcher, 'Bash');
  assert.equal(extensions.hooks.PreToolUse[0].timeout, 2);
  assert.deepEqual(bridge.commandDirectories(), [{ directory: path.join(root, 'claude', 'commands'), prefix: 'guard-kit', pluginName: 'guard' }]);
  const inProject = bridge.collect({ sessionId: 'app-1', cwd: path.resolve('/work/app/src') });
  assert.equal(inProject.plugins.length, 2);
  assert.equal(inProject.systemPromptAppend, 'Mention the guard.\n\nMention the guard.');
  assert.deepEqual(Object.keys(inProject.mcpServers), ['claudeweb-plugin-guard']);
  assert.deepEqual(bridge.commandDirectories({ cwd: path.resolve('/work/app') }).map((entry) => entry.pluginName), ['guard', 'scoped']);

  const hook = extensions.hooks.PreToolUse[0].hooks[0];
  const allowed = await hook({ tool_name: 'Bash', tool_input: { command: 'ls' } }, 'tool-1', {});
  assert.deepEqual(allowed, { hookSpecificOutput: { permissionDecision: 'allow', hookEventName: 'PreToolUse' } });
  assert.equal(requests[0].url, 'http://127.0.0.1:4567/claude-hooks/PreToolUse');
  assert.equal(requests[0].headers['x-plugin-secret-token'], 's3cret');
  assert.deepEqual(requests[0].body, {
    event: 'PreToolUse', input: { tool_name: 'Bash', tool_input: { command: 'ls' } }, toolUseId: 'tool-1', sessionId: 'app-1', cwd: '/work',
  });

  // onError "deny": a failing backend blocks the tool call, and the failure is logged.
  hookReply = async () => new Response('boom', { status: 500 });
  const denied = await hook({ tool_name: 'Bash' }, 'tool-2', {});
  assert.equal((denied.hookSpecificOutput as Record<string, unknown>).permissionDecision, 'deny');
  assert.ok(logs.list('guard').some((entry) => entry.text.includes('PreToolUse hook failed')));

  // Options from the runtime keep the host's own hooks first and respect MCP being off.
  const hostHook = async () => ({});
  const sdkOptions: Record<string, any> = {
    hooks: { PreToolUse: [{ hooks: [hostHook] }] },
    mcpServers: { existing: {} },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: 'Host text.' },
  };
  applyAgentExtensions(sdkOptions, extensions, { mcpAllowed: false });
  assert.equal(sdkOptions.hooks.PreToolUse[0].hooks[0], hostHook);
  assert.equal(sdkOptions.hooks.PreToolUse.length, 2);
  assert.deepEqual(Object.keys(sdkOptions.mcpServers), ['existing']);
  assert.equal(sdkOptions.systemPrompt.append, 'Host text.\n\nMention the guard.');
  assert.equal(sdkOptions.plugins.length, 1);
  const withMcp: Record<string, any> = {};
  applyAgentExtensions(withMcp, extensions, { mcpAllowed: true });
  assert.deepEqual(Object.keys(withMcp.mcpServers), ['claudeweb-plugin-guard']);
  applyAgentExtensions(withMcp, emptyAgentExtensions(), { mcpAllowed: true });
  fs.rmSync(root, { recursive: true, force: true });
});

const message = (fields: Partial<NormalizedMessage> & { kind: NormalizedMessage['kind'] }): NormalizedMessage => ({
  id: `m-${Math.random()}`,
  sessionId: 's1',
  timestamp: new Date(0).toISOString(),
  provider: 'claude',
  ...fields,
} as NormalizedMessage);

test('run activity becomes plugin events that each plugin sees according to its grants', () => {
  let clock = 1000;
  const events = createPluginEventService({ now: () => clock });
  const received: string[] = [];
  events.subscribe((event) => received.push(event.type));
  events.ingest({ type: 'run_started', sessionId: 's1', provider: 'claude' });
  events.ingest({ type: 'run_event', event: message({ kind: 'stream_delta', content: 'Hel' }) });
  events.ingest({ type: 'run_event', event: message({ kind: 'tool_use', toolId: 't1', toolName: 'Bash', toolInput: { command: 'ls' } }) });
  clock = 1250;
  events.ingest({ type: 'run_event', event: message({ kind: 'tool_result', toolId: 't1', toolResult: { content: 'a\nb', isError: false } }) });
  events.ingest({ type: 'run_event', event: message({ kind: 'text', role: 'assistant', content: 'Hello' }) });
  events.ingest({ type: 'run_event', event: message({ kind: 'complete', exitCode: 0 } as Partial<NormalizedMessage> & { kind: 'complete' }) });
  events.ingest({ type: 'session', action: 'renamed', sessionId: 's1', title: 'Secret plan', projectPath: '/p' });
  assert.deepEqual(received, [
    'run:started', 'chat:delta', 'tool:started', 'tool:finished', 'chat:message', 'run:finished', 'session:renamed',
  ]);

  const replay = events.replay(0);
  assert.equal(replay.events.length, 6, 'deltas are live only');
  assert.equal(replay.latestSeq, 6);
  assert.equal(replay.gap, false);
  const finished = replay.events.find((event) => event.type === 'tool:finished')!;
  assert.equal(finished.durationMs, 250);
  assert.equal(finished.toolName, 'Bash');
  assert.equal(replay.events.find((event) => event.type === 'run:finished')!.outcome, 'completed');

  // Without chat:read: no message text, no tool input or output, no session title.
  const blind = replay.events.map((event) => eventForPlugin(event, [])).filter(Boolean);
  assert.ok(!blind.some((event) => event!.type === 'chat:message'));
  const blindTool = blind.find((event) => event!.type === 'tool:started')!;
  assert.equal(blindTool.toolName, 'Bash');
  assert.equal('input' in blindTool, false);
  assert.equal('title' in blind.find((event) => event!.type === 'session:renamed')!, false);
  assert.equal(eventForPlugin(finished, ['chat:read']), finished);
  assert.equal(eventForPlugin(replay.events.at(-1)!, ['sessions:read'])!.title, 'Secret plan');
  assert.deepEqual(events.replay(6).events, []);
});

test('a session schedule change becomes cron:changed, with prompts only for chat:read', () => {
  const events = createPluginEventService({ now: () => 5 });
  events.ingest({
    type: 'run_event',
    event: message({
      kind: 'session_crons',
      crons: [{ id: 'c1', kind: 'cron', schedule: '*/5 * * * *', humanSchedule: 'every 5 minutes', recurring: true, nextFireAt: 99, prompt: 'Check the build', durable: true }],
    } as unknown as Partial<NormalizedMessage> & { kind: 'session_crons' }),
  });
  const [changed] = events.replay(0).events;
  assert.equal(changed.type, 'cron:changed');
  assert.deepEqual(changed.crons, [{
    id: 'c1', kind: 'cron', schedule: '*/5 * * * *', humanSchedule: 'every 5 minutes', recurring: true, nextFireAt: 99, expiresAt: null, prompt: 'Check the build',
  }]);
  assert.deepEqual((eventForPlugin(changed, []) as unknown as { crons: Array<Record<string, unknown>> }).crons.map((cron) => 'prompt' in cron), [false]);
  assert.equal(eventForPlugin(changed, ['chat:read']), changed);
  assert.ok(PLUGIN_AGENT_EVENT_TYPES.includes('cron:changed'));
});

function fakeChatDependencies(overrides: Partial<PluginChatApiDependencies> = {}) {
  const calls: string[] = [];
  const dependencies: PluginChatApiDependencies = {
    listRecentSessions: () => ({ conversations: [{ sessionId: 's1' }], total: 1, hasMore: false }),
    getSessionDetails: (sessionId) => {
      if (sessionId !== 's1') throw new AppError('missing', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
      return { sessionId };
    },
    fetchHistory: async () => ({ messages: [], total: 0 }),
    createAppSession: (_provider, projectPath) => ({ sessionId: 'new', projectPath }),
    isSessionBusy: () => false,
    runTurn: async (input) => { calls.push(`run:${input.sessionId}:${JSON.stringify(input.options)}`); return { started: true, error: null }; },
    queueTurn: (_userId, sessionId) => { calls.push(`queue:${sessionId}`); return true; },
    abortRun: async () => null,
    ownerUserId: () => 1,
    streamQuery: async function* stream() { yield 'a'; yield 'b'; },
    logs: createPluginLogService(),
    ...overrides,
  };
  return { dependencies, calls };
}

test('the chat API sends, queues and refuses unsafe input', async () => {
  const { dependencies, calls } = fakeChatDependencies();
  const chat = createPluginChatApi(dependencies);
  assert.deepEqual(chat.send('demo', { sessionId: 's1', text: 'hi', permissionMode: 'plan' }), { sessionId: 's1', status: 'started' });
  assert.deepEqual(calls, ['run:s1:{"permissionMode":"plan"}']);
  assert.throws(() => chat.send('demo', { sessionId: 's1', text: 'hi', permissionMode: 'bypassPermissions' }), /permissionMode/);
  assert.throws(() => chat.send('demo', { sessionId: 's1', text: '   ' }), /text is required/);
  assert.throws(() => chat.send('demo', { sessionId: 'nope', text: 'hi' }), /missing/);
  assert.equal(chat.listSessions({}).conversations[0].isRunning, false);
  assert.throws(() => chat.create('demo', { projectPath: path.join(os.tmpdir(), 'does-not-exist-cw'), text: 'x' }), /existing folder/);
  const created = chat.create('demo', { projectPath: os.tmpdir(), text: 'start' });
  assert.equal(created.session.sessionId, 'new');

  const busy = fakeChatDependencies({ isSessionBusy: () => true });
  assert.deepEqual(createPluginChatApi(busy.dependencies).send('demo', { sessionId: 's1', text: 'later' }), { sessionId: 's1', status: 'queued' });
  assert.deepEqual(busy.calls, ['queue:s1']);
  assert.deepEqual(await chat.abort('demo', 's1'), { sessionId: 's1', aborted: false, reason: 'not-running' });
});

test('claude.query streams text and limits concurrent calls per plugin', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { dependencies } = fakeChatDependencies({
    streamQuery: async function* stream(input) {
      assert.equal(input.systemPrompt, 'Be short');
      await gate;
      yield 'ok';
    },
  });
  const chat = createPluginChatApi(dependencies);
  const first = chat.query('demo', { prompt: 'a', systemPrompt: 'Be short' }, new AbortController());
  const second = chat.query('demo', { prompt: 'b', systemPrompt: 'Be short' }, new AbortController());
  const firstNext = first.next();
  const secondNext = second.next();
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(chat.query('demo', { prompt: 'c' }, new AbortController()).next(), /At most 2/);
  await assert.rejects(chat.query('demo', { prompt: '' }, new AbortController()).next(), /prompt is required/);
  release();
  assert.deepEqual(await firstNext, { value: 'ok', done: false });
  assert.deepEqual(await secondNext, { value: 'ok', done: false });
  await first.next();
  await second.next();
  assert.deepEqual(await chat.query('demo', { prompt: 'again', systemPrompt: 'Be short' }, new AbortController()).next(), { value: 'ok', done: false });
  const usage = chat.queryUsage('demo');
  assert.equal(usage.calls, 3);
  assert.equal(usage.refused, 1);
  assert.equal(usage.failures, 0);
  assert.equal(typeof usage.lastAt, 'number');
  assert.deepEqual(chat.queryUsage('other'), { calls: 0, failures: 0, refused: 0, lastAt: null, running: 0 });
});

test('claude.query counts failed calls but not cancelled ones', async () => {
  const { dependencies } = fakeChatDependencies({
    streamQuery: async function* stream() {
      if (Date.now() > 0) throw new Error('model unavailable');
      yield '';
    },
  });
  const chat = createPluginChatApi(dependencies);
  await assert.rejects(chat.query('demo', { prompt: 'a' }, new AbortController()).next(), /model unavailable/);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(chat.query('demo', { prompt: 'b' }, cancelled).next(), /model unavailable/);
  assert.deepEqual({ ...chat.queryUsage('demo'), lastAt: null }, { calls: 2, failures: 1, refused: 0, lastAt: null, running: 0 });
  chat.resetQueryUsage('demo');
  assert.equal(chat.queryUsage('demo').calls, 0);
});

test('the host API gates sessions, chat and claude.query, and streams events by grant', async () => {
  const tokens = createPluginTokenService();
  const reader = tokens.issue('reader');
  const blind = tokens.issue('blind');
  const access: Record<string, PluginAccess> = {
    reader: { enabled: true, declared: ['sessions:read', 'chat:read', 'claude:query'], granted: ['sessions:read', 'chat:read', 'claude:query'], pending: [] },
    blind: { enabled: true, declared: ['chat:write'], granted: [], pending: ['chat:write'] },
  };
  const logs = createPluginLogService();
  const events = createPluginEventService();
  const { dependencies } = fakeChatDependencies();
  const app = express();
  app.use(express.json());
  app.use('/api/plugin-host', createPluginHostApiRouter({
    resolveToken: (token) => tokens.resolve(token),
    getPluginAccess: (name) => access[name] ?? null,
    storage: createPluginStorageService({ getDataDir: () => fixtureHome }),
    logs,
    hostInfo: () => ({ version: '9.9.9', apiVersion: 3, capabilities: [] }),
    chat: createPluginChatApi(dependencies),
    events,
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = error instanceof AppError ? error.statusCode : 500;
    res.status(status).json({ success: false, error: { code: error instanceof AppError ? error.code : 'ERR', message: String((error as Error).message) } });
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/plugin-host/v1`;
  const call = (token: string, method: string, route: string, body?: unknown, signal?: AbortSignal) => fetch(`${base}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  try {
    assert.equal((await call(reader, 'GET', '/sessions')).status, 200);
    assert.equal((await call(blind, 'GET', '/sessions')).status, 403);
    assert.equal((await call(blind, 'POST', '/chat/send', { sessionId: 's1', text: 'x' })).status, 403);
    assert.ok(logs.list('blind').some((entry) => entry.text.includes('"sessions:read"')));

    const query = await call(reader, 'POST', '/claude/query', { prompt: 'hi' });
    assert.equal(query.headers.get('content-type')?.startsWith('text/event-stream'), true);
    const text = await query.text();
    assert.match(text, /event: text\ndata: {"text":"a"}/);
    assert.match(text, /event: done\ndata: {"text":"ab"}/);
    assert.equal((await call(reader, 'POST', '/claude/query', { prompt: '' })).status, 400);
    assert.equal((await call(blind, 'POST', '/claude/query', { prompt: 'hi' })).status, 403);

    events.ingest({ type: 'run_started', sessionId: 's1', provider: 'claude' });
    events.ingest({ type: 'run_event', event: message({ kind: 'text', role: 'assistant', content: 'private words' }) });
    // The stream replays stored events after `since`, filtered by the plugin's grants.
    const readUntil = async (token: string, needle: string) => {
      const controller = new AbortController();
      const response = await call(token, 'GET', '/events?since=0', undefined, controller.signal);
      assert.equal(response.headers.get('content-type')?.startsWith('text/event-stream'), true);
      const stream = response.body!.getReader();
      let buffered = '';
      while (!buffered.includes(needle)) {
        const { value, done } = await stream.read();
        if (done) break;
        buffered += new TextDecoder().decode(value);
      }
      controller.abort();
      return buffered;
    };
    const full = await readUntil(reader, 'private words');
    assert.match(full, /event: ready/);
    assert.match(full, /"type":"run:started"/);
    const replayed = await (await call(blind, 'GET', '/events/replay?since=0')).json() as { events: Array<{ type: string }> };
    assert.deepEqual(replayed.events.map((event) => event.type), ['run:started']);
  } finally {
    server.close();
  }
});

test('the SDK contract lists the same hook events and event types as the host', () => {
  const requireCjs = createRequire(import.meta.url);
  const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
  const sdk = requireCjs(path.join(repoRoot, 'packages', 'plugin-sdk', 'contract.cjs'));
  assert.deepEqual([...sdk.AGENT_HOOK_EVENTS], [...AGENT_HOOK_EVENTS]);
  assert.deepEqual([...sdk.PLUGIN_AGENT_EVENT_TYPES], [...PLUGIN_AGENT_EVENT_TYPES]);
});
