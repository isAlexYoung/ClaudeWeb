import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { c as createTar } from 'tar';

import { AppError } from '@/shared/utils.js';

import { createPluginAgentBridge } from '../plugin-agent-bridge.service.js';
import { readClaudePluginInventory } from '../plugin-claude-inventory.js';
import { createPluginLogService } from '../plugin-logs.service.js';
import { createPluginsService } from '../plugins.service.js';

// Isolate HOME before importing the registry, which binds ~/.claude-code-ui at module load.
const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-review-home-'));
const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const registry = await import('../plugin-registry.service.js');

process.on('exit', () => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(fixtureHome, { recursive: true, force: true });
});

async function packPlugin(manifest: Record<string, unknown>, files: Record<string, string> = {}): Promise<Buffer> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-review-pack-'));
  const dir = path.join(root, 'package');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  const file = path.join(root, 'plugin.tgz');
  await createTar({ gzip: true, file, cwd: root, portable: true }, ['package']);
  return fs.readFileSync(file);
}

function stagingDirs(): string[] {
  return fs.readdirSync(registry.getPluginsDir()).filter((name: string) => name.startsWith('.tmp-'));
}

function createService() {
  const logs = createPluginLogService();
  const service = createPluginsService({
    scanPlugins: registry.scanPlugins,
    readConfig: registry.getPluginsConfig,
    saveConfig: registry.savePluginsConfig,
    getPluginDirectory: registry.getPluginDir,
    resolveAsset: () => null,
    assetIsFile: () => false,
    contentType: () => 'text/plain',
    install: (source, options) => registry.installPluginFromSource(source, options),
    update: async () => ({}),
    uninstall: async (name) => { await registry.uninstallPlugin(name); },
    review: (source, options) => registry.stagePluginForReview(source, options),
    installReviewed: (id) => registry.installReviewedPlugin(id),
    discardReview: (id) => registry.discardPluginReview(id),
    savePermissions: registry.savePluginPermissions,
    startServer: async () => 4000,
    stopServer: async () => undefined,
    getServerPort: () => undefined,
    isServerRunning: () => false,
    logs,
    logError: () => undefined,
  });
  return { service, logs };
}

const NOTES_MANIFEST = {
  name: 'notes',
  displayName: '%name%',
  description: 'Keeps notes',
  version: '1.2.0',
  author: 'Ann',
  minPluginApi: 3,
  server: 'server.cjs',
  permissions: ['storage:server', 'chat:read', 'claude:plugin', 'agent:hooks', 'agent:tools', 'notifications'],
  claudePlugin: 'claude',
  agentHooks: [{ event: 'PreToolUse', matcher: 'Bash' }, { event: 'PreToolUse', matcher: 'Write' }],
  contributes: {
    tools: [{ name: 'save_note', description: 'Saves a note', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
    systemPromptAppend: 'Use save_note to remember decisions.',
  },
  dependencies: { 'quote-service': '^1.0.0' },
};

const NOTES_FILES = {
  'server.cjs': '',
  // The build leaves a mark, so the test can tell whether it ran.
  'package.json': JSON.stringify({ name: 'notes', version: '1.2.0', private: true, scripts: { build: 'node build.cjs' } }),
  'build.cjs': "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'built.txt'), 'yes');",
  'locales/en.json': JSON.stringify({ strings: { name: 'Session notes' } }),
  'locales/zh-CN.json': JSON.stringify({ meta: { displayName: '会话笔记' }, strings: { name: '会话笔记' } }),
  'claude/.claude-plugin/plugin.json': JSON.stringify({ name: 'notes-cc' }),
  'claude/commands/note.md': '# note',
  'claude/commands/git/push.md': '# push',
  'claude/agents/summarizer.md': '# summarizer',
  'claude/skills/tidy/SKILL.md': '# tidy',
  'claude/.mcp.json': JSON.stringify({ mcpServers: { memory: { command: 'node' } } }),
};

test('a review fetches and describes a plugin without running any of it; confirming builds, installs and grants', { timeout: 240_000 }, async () => {
  const { service, logs } = createService();
  const upload = await packPlugin(NOTES_MANIFEST, NOTES_FILES);

  const review = await service.reviewArchive(upload, '../notes-1.2.0.tgz', 'zh-CN');
  assert.match(review.id, /^[a-f0-9]{32}$/);
  assert.equal(review.source, 'upload: notes-1.2.0.tgz');
  assert.equal(review.plugin.name, 'notes');
  assert.equal(review.plugin.displayName, '会话笔记');
  assert.equal(review.plugin.version, '1.2.0');
  assert.deepEqual(review.plugin.permissions, NOTES_MANIFEST.permissions);
  assert.deepEqual(review.build, { installsDependencies: false, buildScript: 'node build.cjs' });
  assert.deepEqual(review.plugin.agent, {
    claudePlugin: { name: 'notes-cc', commands: ['git:push', 'note'], agents: ['summarizer'], skills: ['tidy'], mcpServers: ['memory'], hooks: false },
    hooks: ['PreToolUse'],
    tools: ['save_note'],
    systemPromptAppend: 'Use save_note to remember decisions.',
  });
  assert.equal(review.plugin.server, true);
  assert.deepEqual(review.dependencies, [{ name: 'quote-service', range: '^1.0.0', status: 'missing', installedVersion: null }]);

  // Fetched into staging only: not listed, not built.
  assert.equal(registry.scanPlugins().some((plugin: { name: string }) => plugin.name === 'notes'), false);
  const staged = stagingDirs();
  assert.equal(staged.length, 1);
  assert.match(staged[0], /^\.tmp-review-/);
  const stagedFiles = fs.readdirSync(path.join(registry.getPluginsDir(), staged[0]), { recursive: true }) as string[];
  assert.equal(stagedFiles.some((file) => file.endsWith('built.txt')), false);
  assert.equal(stagedFiles.some((file) => file.includes('node_modules')), false);

  // English is the fallback for the `%key%` name.
  const english = await service.reviewArchive(upload, 'notes.tgz', 'fr');
  assert.equal(english.plugin.displayName, 'Session notes');
  assert.equal((await service.discardInstall(english.id)).discarded, true);

  const result = await service.confirmInstall(review.id, ['storage:server', 'chat:read', 'notifications', 'bogus']);
  assert.equal(result.reviewed, true);
  const scanned = registry.scanPlugins().find((plugin: { name: string }) => plugin.name === 'notes');
  assert.ok(scanned);
  // Only grantable, declared permissions are stored; the rest wait for approval.
  assert.deepEqual(scanned.grantedPermissions, ['storage:server', 'chat:read', 'notifications']);
  assert.deepEqual([...scanned.pendingPermissions].sort(), ['agent:hooks', 'agent:tools', 'claude:plugin']);
  assert.deepEqual(scanned.source, { kind: 'archive', filename: 'notes-1.2.0.tgz' });
  assert.equal(fs.readFileSync(path.join(registry.getPluginDir('notes'), 'built.txt'), 'utf8'), 'yes');
  assert.deepEqual(stagingDirs(), []);
  assert.ok(logs.list('notes').some((entry) => entry.text.includes('Permissions granted at install: [storage:server, chat:read, notifications]')));

  // The plugin list says what its Claude Code folder adds, and whether its prompt text is used.
  assert.deepEqual(scanned.claudeInventory, (review.plugin.agent as { claudePlugin: unknown }).claudePlugin);
  assert.equal(scanned.systemPromptEnabled, true);
  registry.savePluginPermissions('notes', ['storage:server', 'chat:read', 'notifications', 'claude:plugin']);
  const bridge = createPluginAgentBridge({
    listPlugins: () => registry.scanPlugins(),
    getPluginDirectory: registry.getPluginDir,
    prepareRpc: async () => { throw new Error('no backend in this test'); },
    logs,
  });
  const context = { sessionId: null, cwd: null };
  assert.equal(bridge.collect(context).systemPromptAppend, 'Use save_note to remember decisions.');
  // Left out on its own: the native plugin still loads, the text does not.
  const saved = registry.savePluginContributionPreferences('notes', { systemPrompt: false });
  assert.equal(saved.systemPromptEnabled, false);
  assert.equal(registry.scanPlugins().find((plugin: { name: string }) => plugin.name === 'notes')?.systemPromptEnabled, false);
  const without = bridge.collect(context);
  assert.equal(without.systemPromptAppend, '');
  assert.equal(without.plugins.length, 1);
  assert.equal(registry.savePluginContributionPreferences('notes', { systemPrompt: true }).systemPromptEnabled, true);
  assert.equal(bridge.collect(context).systemPromptAppend, 'Use save_note to remember decisions.');
  assert.throws(() => registry.savePluginContributionPreferences('notes', { systemPrompt: 'no' }), (error: unknown) => error instanceof AppError && error.code === 'INVALID_PLUGIN_CONTRIBUTIONS');

  // Scoped to projects: nothing loads until the user picks a project, then only in and below it.
  const invalid = (error: unknown) => error instanceof AppError && error.code === 'INVALID_PLUGIN_CONTRIBUTIONS';
  const project = path.resolve(os.tmpdir(), 'cw-scope-project');
  const scoped = registry.savePluginContributionPreferences('notes', { agentScope: 'projects' });
  assert.equal(scoped.agentScope, 'projects');
  assert.deepEqual(scoped.agentProjects, []);
  assert.equal(bridge.collect({ sessionId: null, cwd: project }).plugins.length, 0);
  registry.savePluginContributionPreferences('notes', { agentProjects: [project, `${project}${path.sep}`] });
  const listed = registry.scanPlugins().find((plugin: { name: string }) => plugin.name === 'notes');
  assert.equal(listed?.agentScope, 'projects');
  assert.deepEqual(listed?.agentProjects, [project]);
  assert.equal(bridge.collect({ sessionId: null, cwd: path.join(project, 'src') }).plugins.length, 1);
  assert.equal(bridge.collect({ sessionId: null, cwd: `${project}-other` }).plugins.length, 0);
  assert.equal(bridge.collect(context).systemPromptAppend, '');
  assert.throws(() => registry.savePluginContributionPreferences('notes', { agentProjects: ['relative/dir'] }), invalid);
  assert.throws(() => registry.savePluginContributionPreferences('notes', { agentScope: 'everywhere' }), invalid);
  // `null` goes back to what the manifest declares (every project here); the picked projects are kept.
  const reset = registry.savePluginContributionPreferences('notes', { agentScope: null });
  assert.equal(reset.agentScope, 'global');
  assert.deepEqual(reset.agentProjects, [project]);
  assert.equal(bridge.collect(context).plugins.length, 1);

  // A review is used once.
  await assert.rejects(service.confirmInstall(review.id, []), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_REVIEW_NOT_FOUND');
  // An installed name is refused at review time, before anything is kept.
  await assert.rejects(service.reviewArchive(upload, 'again.tgz'), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_ALREADY_INSTALLED');
  assert.deepEqual(stagingDirs(), []);
  await registry.uninstallPlugin('notes');
});

test('declining removes the fetched source; URLs typed by the user stay limited to https, ssh and npm', async () => {
  const { service } = createService();
  const upload = await packPlugin({ name: 'plain', displayName: 'Plain', version: '1.0.0', entry: 'index.js', build: { mode: 'prebuilt' } }, { 'index.js': '' });
  const review = await service.reviewArchive(upload, 'plain.tgz');
  assert.deepEqual(review.build, { installsDependencies: false, buildScript: null });
  assert.deepEqual(review.plugin.permissions, []);
  assert.equal((review.plugin.agent as { claudePlugin: unknown }).claudePlugin, null);
  assert.equal(stagingDirs().length, 1);
  assert.deepEqual(await service.discardInstall(review.id), { success: true, discarded: true });
  assert.deepEqual(stagingDirs(), []);
  assert.deepEqual(await service.discardInstall(review.id), { success: true, discarded: false });
  await assert.rejects(service.confirmInstall(review.id, []), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_REVIEW_NOT_FOUND');
  assert.equal(registry.scanPlugins().some((plugin: { name: string }) => plugin.name === 'plain'), false);

  for (const typed of ['http://example.test/p.git', 'file:///etc', '']) {
    await assert.rejects(service.reviewInstall(typed), (error: unknown) => error instanceof AppError && error.code === 'INVALID_PLUGIN_URL', typed);
  }
  await assert.rejects(service.reviewArchive(Buffer.alloc(0), 'empty.tgz'), (error: unknown) => error instanceof AppError && error.code === 'INVALID_PLUGIN_SOURCE');
  // A broken manifest fails the review and leaves nothing behind.
  const broken = await packPlugin({ name: 'Bad Name!', displayName: 'Bad' });
  await assert.rejects(service.reviewArchive(broken, 'bad.tgz'), (error: unknown) => error instanceof AppError && error.code === 'INVALID_PLUGIN_MANIFEST');
  assert.deepEqual(stagingDirs(), []);
});

test('the inventory of a native Claude Code folder lists what Claude gets, and stays inside the plugin', () => {
  const example = fileURLToPath(new URL('../../../../../examples/plugins/session-notes/', import.meta.url));
  assert.deepEqual(readClaudePluginInventory(example, 'claude'), {
    name: 'session-notes', commands: ['notes'], agents: ['note-keeper'], skills: [], mcpServers: [], hooks: false,
  });
  assert.equal(readClaudePluginInventory(example, '../quote-board'), null);
  assert.equal(readClaudePluginInventory(example, 'missing'), null);
});
