import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { AppError } from '@/shared/utils.js';

import {
  ALLOWED_PLUGIN_SLOTS,
  computePermissionState,
  HOST_CAPABILITIES,
  isGrantablePermission,
  PLUGIN_API_VERSION,
  PLUGIN_PERMISSIONS,
} from '../plugin-contract.js';
import {
  PLUGIN_ACTION_SLOTS,
  PLUGIN_KEYED_SLOTS,
  PLUGIN_VIEW_SLOTS,
  THEME_BASES,
  THEME_TOKENS,
  WHEN_VARIABLES,
} from '../plugin-contributes.js';
import { classifyDevChanges, createPluginDevWatcher } from '../plugin-dev-watcher.service.js';
import { createPluginHostApiRouter, type PluginAccess } from '../plugin-host-api.routes.js';
import { createPluginLogService } from '../plugin-logs.service.js';
import { createPluginStorageService } from '../plugin-storage.service.js';
import { createPluginTokenService, pluginTokens } from '../plugin-token.service.js';
import { createPluginsService } from '../plugins.service.js';

const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const requireCjs = createRequire(import.meta.url);

// Isolate HOME before importing the registry, which binds ~/.claude-code-ui at module load.
// Anything that imports the registry (plugin-process.service.js included) must be imported
// dynamically below, never statically above.
const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-v3-home-'));
const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const {
  getPluginDir,
  getPluginsConfig,
  registerDevPlugin,
  savePluginPermissions,
  scanPlugins,
  uninstallPlugin,
  updatePluginFromGit,
} = await import('../plugin-registry.service.js');
const {
  hostBaseUrlFromAddress,
  setPluginHostBaseUrl,
  startPluginServer,
  stopPluginServer,
} = await import('../plugin-process.service.js');

process.on('exit', () => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(fixtureHome, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePlugin(dir: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
}

async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test('API v3 advertises the new host capabilities', () => {
  assert.equal(PLUGIN_API_VERSION, 3);
  for (const capability of ['host-api-v1', 'storage-server-v1', 'permissions-enforced-v1', 'plugin-logs-v1', 'dev-mode-v1']) {
    assert.ok((HOST_CAPABILITIES as readonly string[]).includes(capability), capability);
  }
  // v2 capabilities stay for existing plugins.
  for (const capability of ['slots:background', 'media-ticket', 'fonts-v1']) {
    assert.ok((HOST_CAPABILITIES as readonly string[]).includes(capability), capability);
  }
});

test('permission state separates granted, pending and informational permissions', () => {
  assert.equal(isGrantablePermission('storage:server'), true);
  assert.equal(isGrantablePermission('media'), false);
  const state = computePermissionState(
    ['storage:server', 'chat:read', 'media', 'storage:server'],
    ['storage:server', 'agent:hooks', 'bogus'],
  );
  assert.deepEqual(state.declared, ['storage:server', 'chat:read', 'media']);
  assert.deepEqual(state.granted, ['storage:server']);
  assert.deepEqual(state.pending, ['chat:read']);
  assert.deepEqual(computePermissionState(undefined, undefined), { declared: [], granted: [], pending: [] });
});

test('plugin tokens resolve to one plugin and stop working when replaced or revoked', () => {
  const tokens = createPluginTokenService();
  const first = tokens.issue('demo');
  assert.match(first, /^cwpt_[A-Za-z0-9_-]{43}$/);
  assert.equal(tokens.resolve(first), 'demo');
  const second = tokens.issue('demo');
  assert.equal(tokens.resolve(first), null);
  assert.equal(tokens.resolve(second), 'demo');
  // A stale exit handler must not revoke the newer token.
  tokens.revoke('demo', first);
  assert.equal(tokens.resolve(second), 'demo');
  tokens.revoke('demo');
  assert.equal(tokens.resolve(second), null);
  assert.equal(tokens.resolve('not-a-token'), null);
  assert.equal(tokens.resolve(undefined), null);
});

test('plugin storage keeps revisions, enforces optimistic locks and quotas', () => {
  const dataRoot = makeTempDir('cw-plugin-kv-');
  const changes: unknown[] = [];
  const storage = createPluginStorageService({
    getDataDir: (name) => { const dir = path.join(dataRoot, name); fs.mkdirSync(dir, { recursive: true }); return dir; },
    maxValueBytes: 64,
    // Entry metadata (revision, updatedAt) counts toward the total.
    maxTotalBytes: 280,
    now: () => 1000,
    onChange: (change) => changes.push(change),
  });

  assert.deepEqual(storage.get('demo', 'theme'), { key: 'theme', exists: false, value: null, revision: 0, updatedAt: null });
  assert.deepEqual(storage.set('demo', 'theme', { color: 'blue' }, { ifRevision: 0 }), { key: 'theme', revision: 1, updatedAt: 1000 });
  assert.throws(() => storage.set('demo', 'theme', 'x', { ifRevision: 0 }), (error: AppError) => error.code === 'PLUGIN_STORAGE_CONFLICT' && error.statusCode === 409);
  assert.equal(storage.set('demo', 'theme', { color: 'red' }, { ifRevision: 1 }).revision, 2);
  assert.deepEqual(storage.get('demo', 'theme').value, { color: 'red' });
  assert.equal(storage.set('demo', 'nested/key.v1', [1, 2, 3]).revision, 1);

  const listing = storage.list('demo');
  assert.equal(listing.revision, 3);
  assert.deepEqual(listing.keys.map((entry) => entry.key).sort(), ['nested/key.v1', 'theme']);

  assert.throws(() => storage.set('demo', '../escape', 1), (error: AppError) => error.code === 'INVALID_PLUGIN_STORAGE_KEY');
  assert.throws(() => storage.set('demo', 'a..b', 1), (error: AppError) => error.code === 'INVALID_PLUGIN_STORAGE_KEY');
  assert.throws(() => storage.set('demo', 'big', 'x'.repeat(100)), (error: AppError) => error.code === 'PLUGIN_STORAGE_QUOTA');
  assert.throws(() => storage.set('demo', 'missing', undefined), (error: AppError) => error.code === 'INVALID_PLUGIN_STORAGE_VALUE');
  storage.set('demo', 'fill1', 'y'.repeat(50));
  assert.throws(() => storage.set('demo', 'fill2', 'z'.repeat(50)), (error: AppError) => error.code === 'PLUGIN_STORAGE_QUOTA');

  assert.deepEqual(storage.delete('demo', 'theme', { ifRevision: 2 }), { key: 'theme', deleted: true });
  assert.deepEqual(storage.delete('demo', 'theme'), { key: 'theme', deleted: false });
  assert.deepEqual(changes.at(-1), { pluginName: 'demo', key: 'theme', revision: 0, deleted: true });

  // Plugins never see each other's keys.
  assert.equal(storage.get('other', 'nested/key.v1').exists, false);
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

test('plugin storage moves an unreadable file aside and never overwrites a newer schema', () => {
  const dataRoot = makeTempDir('cw-plugin-kv-');
  const dir = path.join(dataRoot, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const warnings: string[] = [];
  const storage = createPluginStorageService({ getDataDir: () => dir, now: () => 42, onWarning: (_name, message) => warnings.push(message) });

  fs.writeFileSync(path.join(dir, 'kv.json'), '{ not json');
  assert.equal(storage.get('demo', 'a').exists, false);
  assert.ok(fs.existsSync(path.join(dir, 'kv.corrupt-42.json')));
  assert.equal(warnings.length, 1);

  const newer = JSON.stringify({ schema: 99, revision: 5, entries: { a: { value: 'kept', revision: 5, updatedAt: 1 } } });
  fs.writeFileSync(path.join(dir, 'kv.json'), newer);
  assert.equal(storage.get('demo', 'a').value, 'kept');
  assert.throws(() => storage.set('demo', 'a', 'changed'), (error: AppError) => error.code === 'PLUGIN_STORAGE_SCHEMA_NEWER');
  assert.equal(fs.readFileSync(path.join(dir, 'kv.json'), 'utf8'), newer);
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

test('plugin logs join split output chunks and keep a bounded history', () => {
  let clock = 0;
  const logs = createPluginLogService({ maxEntries: 3, now: () => ++clock });
  logs.appendChunk('demo', 'stdout', 'hel');
  logs.appendChunk('demo', 'stdout', 'lo\nwor');
  assert.deepEqual(logs.list('demo').map((entry) => entry.text), ['hello']);
  logs.flush('demo');
  assert.deepEqual(logs.list('demo').map((entry) => entry.text), ['hello', 'wor']);
  logs.append('demo', 'stderr', 'oops\n\nagain');
  const entries = logs.list('demo');
  assert.deepEqual(entries.map((entry) => entry.text), ['wor', 'oops', 'again']);
  assert.equal(entries[1].level, 'warn');
  assert.deepEqual(logs.list('demo', entries[1].seq).map((entry) => entry.text), ['again']);
  logs.clear('demo');
  assert.deepEqual(logs.list('demo'), []);
});

test('host base URL is derived from the listening address', () => {
  assert.equal(hostBaseUrlFromAddress({ address: '::', family: 'IPv6', port: 3001 }), 'http://127.0.0.1:3001');
  assert.equal(hostBaseUrlFromAddress({ address: '0.0.0.0', family: 'IPv4', port: 8080 }), 'http://127.0.0.1:8080');
  assert.equal(hostBaseUrlFromAddress({ address: '192.168.1.5', family: 'IPv4', port: 3001 }), 'http://192.168.1.5:3001');
  assert.equal(hostBaseUrlFromAddress({ address: '::1', family: 'IPv6', port: 3001 }), 'http://[::1]:3001');
  assert.equal(hostBaseUrlFromAddress(null), null);
  assert.equal(hostBaseUrlFromAddress('/tmp/socket'), null);
});

test('host API authenticates plugin tokens and enforces granted permissions', async () => {
  const tokens = createPluginTokenService();
  const logs = createPluginLogService();
  const dataRoot = makeTempDir('cw-plugin-hostapi-');
  const storage = createPluginStorageService({
    getDataDir: (name) => { const dir = path.join(dataRoot, name); fs.mkdirSync(dir, { recursive: true }); return dir; },
  });
  const access: Record<string, PluginAccess> = {
    granted: { enabled: true, declared: ['storage:server'], granted: ['storage:server'], pending: [] },
    pending: { enabled: true, declared: ['storage:server'], granted: [], pending: ['storage:server'] },
    disabled: { enabled: false, declared: [], granted: [], pending: [] },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/plugin-host', createPluginHostApiRouter({
    resolveToken: (token) => tokens.resolve(token),
    getPluginAccess: (name) => access[name] ?? null,
    storage,
    logs,
    hostInfo: () => ({ version: '9.9.9', apiVersion: 3, capabilities: ['host-api-v1'] }),
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message, details: error.details } });
      return;
    }
    res.status(500).json({ success: false });
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}/api/plugin-host/v1`;
  const call = async (token: string | null, method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() as any };
  };

  try {
    assert.equal((await call(null, 'GET', '/info')).status, 401);
    assert.equal((await call('cwpt_' + 'a'.repeat(43), 'GET', '/info')).body.error.code, 'PLUGIN_TOKEN_INVALID');

    const grantedToken = tokens.issue('granted');
    const info = await call(grantedToken, 'GET', '/info');
    assert.equal(info.status, 200);
    assert.equal(info.body.pluginName, 'granted');
    assert.equal(info.body.apiVersion, 3);
    assert.deepEqual(info.body.permissions.granted, ['storage:server']);

    assert.equal((await call(grantedToken, 'PUT', '/storage/prefs/theme', { value: { dark: true } })).body.revision, 1);
    assert.deepEqual((await call(grantedToken, 'GET', '/storage/prefs/theme')).body.value, { dark: true });
    assert.equal((await call(grantedToken, 'PUT', '/storage/prefs/theme', { value: 1, ifRevision: 0 })).status, 409);
    assert.equal((await call(grantedToken, 'GET', '/storage')).body.keys.length, 1);
    assert.equal((await call(grantedToken, 'DELETE', '/storage/prefs/theme?ifRevision=1')).body.deleted, true);

    const pendingToken = tokens.issue('pending');
    const denied = await call(pendingToken, 'GET', '/storage');
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'PLUGIN_PERMISSION_DENIED');
    assert.equal(denied.body.error.details.permission, 'storage:server');
    assert.match(logs.list('pending').at(-1)!.text, /storage:server/);
    // The pending plugin cannot read what the granted plugin stored either way.
    assert.equal((await call(pendingToken, 'GET', '/info')).status, 200);

    const disabledToken = tokens.issue('disabled');
    assert.equal((await call(disabledToken, 'GET', '/info')).body.error.code, 'PLUGIN_DISABLED');
    assert.equal((await call(grantedToken, 'GET', '/nope')).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('development changes are classified into frontend, backend and manifest reloads', () => {
  const manifest = { entry: 'dist/index.js', server: './dist/server.cjs' };
  assert.deepEqual(classifyDevChanges(['dist/index.js'], manifest), ['frontend']);
  assert.deepEqual(classifyDevChanges(['dist/server.cjs'], manifest), ['server']);
  assert.deepEqual(classifyDevChanges(['dist/index.js', 'dist/server.cjs'], manifest).sort(), ['frontend', 'server']);
  assert.deepEqual(classifyDevChanges(['manifest.json'], manifest).sort(), ['frontend', 'manifest', 'server']);
  assert.deepEqual(classifyDevChanges(['manifest.json'], { entry: 'index.js' }).sort(), ['frontend', 'manifest']);
});

test('the development watcher reports debounced changes and ignores node_modules', async () => {
  const dir = makeTempDir('cw-plugin-devwatch-');
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  const reloads: Array<{ scopes: string[]; files: string[] }> = [];
  const watcher = createPluginDevWatcher({
    debounceMs: 50,
    readManifest: () => ({ entry: 'dist/index.js', server: 'dist/server.cjs' }),
    onReload: (_name, scopes, files) => reloads.push({ scopes, files }),
  });
  watcher.watch('demo', dir);
  try {
    // Give the platform watcher a moment to attach.
    await new Promise((resolve) => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(dir, 'node_modules', 'ignored.js'), 'x');
    fs.writeFileSync(path.join(dir, 'dist', 'index.js'), 'export {}');
    await waitFor(() => reloads.length > 0);
    assert.ok(reloads[0].scopes.includes('frontend'));
    assert.ok(reloads[0].files.includes('dist/index.js'));
    assert.ok(!reloads.flatMap((reload) => reload.files).some((file) => file.includes('node_modules')));
    assert.deepEqual(watcher.watchedNames(), ['demo']);
    watcher.sync([]);
    assert.deepEqual(watcher.watchedNames(), []);
  } finally {
    watcher.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('development plugins are registered in place, never copied or deleted', async () => {
  const devDir = makeTempDir('cw-dev-plugin-');
  writePlugin(devDir, {
    name: 'dev-demo',
    displayName: 'Dev Demo',
    version: '0.1.0',
    entry: 'index.js',
    slots: ['overlay'],
    permissions: ['storage:server', 'media'],
  }, { 'index.js': 'export function mountLayer() {}' });

  assert.throws(() => registerDevPlugin('relative/path'), (error: AppError) => error.code === 'INVALID_DEV_PLUGIN_PATH');
  assert.throws(() => registerDevPlugin(path.join(devDir, 'missing')), (error: AppError) => error.code === 'DEV_PLUGIN_NOT_FOUND');

  const manifest = registerDevPlugin(devDir);
  assert.equal(manifest.name, 'dev-demo');
  // Guard: the registry must write into the fixture HOME, never the real one.
  assert.ok(fs.existsSync(path.join(fixtureHome, '.claude-code-ui', 'plugins.json')), 'registry is not using the fixture HOME');
  // Registering the same directory again is harmless.
  registerDevPlugin(devDir);
  assert.equal(getPluginsConfig()._host.devPlugins.length, 1);

  const plugin = scanPlugins().find((candidate) => candidate.name === 'dev-demo');
  assert.ok(plugin);
  assert.equal(plugin.dev, true);
  assert.equal(plugin.devPath, fs.realpathSync(devDir));
  assert.equal(plugin.repoUrl, null);
  assert.deepEqual(plugin.permissions, ['storage:server', 'media']);
  assert.deepEqual(plugin.grantedPermissions, []);
  assert.deepEqual(plugin.pendingPermissions, ['storage:server']);
  assert.equal(getPluginDir('dev-demo'), fs.realpathSync(devDir));

  const state = savePluginPermissions('dev-demo', ['storage:server', 'chat:read', 'media']);
  assert.deepEqual(state.granted, ['storage:server']);
  assert.deepEqual(scanPlugins().find((candidate) => candidate.name === 'dev-demo')?.pendingPermissions, []);
  assert.throws(() => savePluginPermissions('dev-demo', 'storage:server'), (error: AppError) => error.code === 'INVALID_PLUGIN_PERMISSIONS');

  await assert.rejects(updatePluginFromGit('dev-demo'), (error: AppError) => error.code === 'DEV_PLUGIN_NOT_UPDATABLE');

  // A missing build output is reported up front.
  const unbuilt = makeTempDir('cw-dev-plugin-unbuilt-');
  writePlugin(unbuilt, { name: 'unbuilt', displayName: 'Unbuilt', entry: 'dist/index.js' });
  assert.throws(() => registerDevPlugin(unbuilt), (error: AppError) => error.code === 'PLUGIN_ARTIFACT_MISSING');

  // Another directory claiming the same plugin name is rejected.
  const clash = makeTempDir('cw-dev-plugin-clash-');
  writePlugin(clash, { name: 'dev-demo', displayName: 'Clash', entry: 'index.js' }, { 'index.js': '' });
  assert.throws(() => registerDevPlugin(clash), (error: AppError) => error.code === 'PLUGIN_ALREADY_INSTALLED');

  await uninstallPlugin('dev-demo');
  assert.ok(fs.existsSync(path.join(devDir, 'manifest.json')), 'developer directory must survive removal');
  assert.equal(scanPlugins().some((candidate) => candidate.name === 'dev-demo'), false);
  assert.deepEqual(getPluginsConfig()._host.devPlugins, []);

  for (const dir of [devDir, unbuilt, clash]) fs.rmSync(dir, { recursive: true, force: true });
});

type Dependencies = Parameters<typeof createPluginsService>[0];

function serviceDependencies(overrides: Partial<Dependencies> = {}): Dependencies {
  return {
    scanPlugins: () => [], readConfig: () => ({}), saveConfig: () => undefined,
    getPluginDirectory: () => null,
    resolveAsset: () => null, assetIsFile: () => false, contentType: () => 'text/plain',
    install: async () => ({ name: 'plugin' }),
    update: async () => ({ name: 'plugin' }),
    uninstall: async () => undefined, startServer: async () => 4000,
    stopServer: async () => undefined, getServerPort: () => undefined,
    isServerRunning: () => false,
    logError: () => undefined, ...overrides,
  };
}

test('browser storage routes require the storage permission on the server', () => {
  const logs = createPluginLogService();
  const calls: string[] = [];
  const storage = {
    list: () => { calls.push('list'); return { revision: 0, totalBytes: 2, maxTotalBytes: 1, keys: [] }; },
    get: () => { calls.push('get'); return { key: 'k', exists: false, value: null, revision: 0, updatedAt: null }; },
    set: () => { calls.push('set'); return { key: 'k', revision: 1, updatedAt: 1 }; },
    delete: () => { calls.push('delete'); return { key: 'k', deleted: false }; },
  } as unknown as Dependencies['storage'];
  let granted: string[] = [];
  const service = createPluginsService(serviceDependencies({
    scanPlugins: () => [{ name: 'demo', enabled: true, permissions: ['storage:server'], grantedPermissions: granted }],
    storage,
    logs,
  }));

  assert.throws(() => service.storageGet('demo', 'k'), (error: AppError) => error.code === 'PLUGIN_PERMISSION_DENIED');
  assert.equal(calls.length, 0);
  assert.match(logs.list('demo')[0].text, /storage:server/);
  granted = ['storage:server'];
  service.storageSet('demo', 'k', 1);
  service.storageGet('demo', 'k');
  service.storageList('demo');
  service.storageDelete('demo', 'k');
  assert.deepEqual(calls, ['set', 'get', 'list', 'delete']);
  assert.throws(() => service.storageGet('missing', 'k'), (error: AppError) => error.code === 'PLUGIN_NOT_FOUND');
});

test('permission changes are saved, logged and announced to open browsers', () => {
  const broadcasts: unknown[] = [];
  const logs = createPluginLogService();
  const service = createPluginsService(serviceDependencies({
    scanPlugins: () => [{ name: 'demo', enabled: true, permissions: ['storage:server'] }],
    savePermissions: (_name, granted) => ({ declared: ['storage:server'], granted: granted as string[], pending: [] }),
    broadcast: (message) => broadcasts.push(message),
    logs,
  }));
  const result = service.setPermissions('demo', ['storage:server']);
  assert.deepEqual(result.permissions.granted, ['storage:server']);
  assert.deepEqual(broadcasts, [{ event: 'permissions_changed', pluginName: 'demo' }]);
  assert.match(logs.list('demo')[0].text, /granted \[storage:server\]/);
  assert.deepEqual(service.getPluginAccess('demo'), { enabled: true, declared: ['storage:server'], granted: [], pending: [] });
  assert.equal(service.getPluginAccess('missing'), null);
});

test('client logs are validated and development reloads restart only what changed', async () => {
  const logs = createPluginLogService();
  const operations: string[] = [];
  const broadcasts: any[] = [];
  let running = true;
  const service = createPluginsService(serviceDependencies({
    scanPlugins: () => [
      { name: 'demo', enabled: true, dev: true, server: 'server.cjs' },
      { name: 'installed', enabled: true, server: 'server.cjs' },
    ],
    getPluginDirectory: () => '/dev/demo',
    isServerRunning: () => running,
    stopServer: async () => { operations.push('stop'); running = false; },
    startServer: async () => { operations.push('start'); running = true; return 4000; },
    broadcast: (message) => broadcasts.push(message),
    logs,
  }));

  service.reportClientLog('demo', { level: 'warn', message: '  Mount failed  ' });
  assert.equal(logs.list('demo')[0].stream, 'client');
  assert.equal(logs.list('demo')[0].level, 'warn');
  assert.equal(logs.list('demo')[0].text, 'Mount failed');
  assert.throws(() => service.reportClientLog('demo', { message: ' ' }), (error: AppError) => error.code === 'INVALID_PLUGIN_LOG');

  await service.reloadDev('demo', ['frontend'], ['dist/index.js']);
  assert.deepEqual(operations, []);
  assert.equal(broadcasts[0].event, 'dev_reload');

  await service.reloadDev('demo', ['server'], ['server.cjs']);
  assert.deepEqual(operations, ['stop', 'start']);

  // Only development plugins reload from file changes.
  await service.reloadDev('installed', ['server'], ['server.cjs']);
  assert.deepEqual(operations, ['stop', 'start']);
  assert.equal(broadcasts.length, 2);
});

test('the SDK package and its doc copies match the host contract', () => {
  const sdk = requireCjs(path.join(repoRoot, 'packages', 'plugin-sdk', 'contract.cjs'));
  assert.equal(sdk.PLUGIN_API_VERSION, PLUGIN_API_VERSION);
  assert.deepEqual([...sdk.HOST_CAPABILITIES], [...HOST_CAPABILITIES]);
  assert.deepEqual([...sdk.PLUGIN_SLOTS], [...ALLOWED_PLUGIN_SLOTS]);
  assert.deepEqual(JSON.parse(JSON.stringify(sdk.PLUGIN_PERMISSIONS)), PLUGIN_PERMISSIONS);
  assert.deepEqual([...sdk.PLUGIN_VIEW_SLOTS], [...PLUGIN_VIEW_SLOTS]);
  assert.deepEqual([...sdk.PLUGIN_ACTION_SLOTS], [...PLUGIN_ACTION_SLOTS]);
  assert.deepEqual([...sdk.PLUGIN_KEYED_SLOTS], [...PLUGIN_KEYED_SLOTS]);
  assert.deepEqual([...sdk.WHEN_VARIABLES], [...WHEN_VARIABLES]);
  assert.deepEqual([...sdk.THEME_TOKENS], [...THEME_TOKENS]);
  assert.deepEqual([...sdk.THEME_BASES], [...THEME_BASES]);
  for (const slot of PLUGIN_VIEW_SLOTS) assert.ok(HOST_CAPABILITIES.includes(`slots:${slot}`), `missing capability slots:${slot}`);
  const read = (relative: string) => fs.readFileSync(path.join(repoRoot, relative), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(read('doc/plugin-sdk/claudeweb-plugin.d.ts'), read('packages/plugin-sdk/index.d.ts'));
  assert.equal(read('doc/plugin-sdk/manifest.schema.json'), read('packages/plugin-sdk/manifest.schema.json'));
  const schema = JSON.parse(read('packages/plugin-sdk/manifest.schema.json'));
  assert.deepEqual(schema.properties.permissions.items.anyOf[0].enum, Object.keys(PLUGIN_PERMISSIONS));
  assert.deepEqual(schema.properties.contributes.properties.views.items.properties.slot.enum, [...PLUGIN_VIEW_SLOTS]);
  assert.deepEqual(schema.properties.contributes.properties.themes.items.properties.base.enum, [...THEME_BASES]);
  const tokenPatterns = Object.keys(schema.properties.contributes.properties.themes.items.properties.tokens.patternProperties)
    .map((pattern) => new RegExp(pattern));
  for (const token of THEME_TOKENS) assert.ok(tokenPatterns.some((pattern) => pattern.test(token)), `schema misses theme token ${token}`);
  // The Vite preset must offer exactly the components the app publishes as @claudeweb/ui.
  const runtimeSource = read('app/src/modules/plugins/sharedRuntime.ts');
  const published = /ui: Object\.freeze\(\{([^}]*)\}\)/.exec(runtimeSource)?.[1]
    .replace(/\/\/[^\n]*/g, '').split(',').map((name) => name.trim()).filter(Boolean);
  const viteSource = read('packages/plugin-sdk/vite.mjs');
  const offered = /'@claudeweb\/ui': \[([^\]]*)\]/.exec(viteSource)?.[1].match(/'([A-Za-z_]+)'/g)?.map((name) => name.slice(1, -1));
  assert.deepEqual([...(offered ?? [])].sort(), [...(published ?? [])].sort());
});

test('a scaffolded backend can use server storage only after the user grants it', async () => {
  const { create } = requireCjs(path.join(repoRoot, 'packages', 'create-claudeweb-plugin', 'index.cjs'));
  const workspace = makeTempDir('cw-plugin-e2e-');
  const pluginDir = path.join(workspace, 'notes-e2e');
  assert.equal(create([pluginDir, '--template', 'server'], { out: () => {}, err: () => {} }), 0);
  assert.equal(registerDevPlugin(pluginDir).name, 'notes-e2e');

  const dataRoot = makeTempDir('cw-plugin-e2e-data-');
  const storage = createPluginStorageService({
    getDataDir: (name) => { const dir = path.join(dataRoot, name); fs.mkdirSync(dir, { recursive: true }); return dir; },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/plugin-host', createPluginHostApiRouter({
    resolveToken: (token) => pluginTokens.resolve(token),
    getPluginAccess: (name) => {
      const plugin = scanPlugins().find((candidate) => candidate.name === name);
      return plugin
        ? { enabled: true, declared: plugin.permissions, granted: plugin.grantedPermissions, pending: plugin.pendingPermissions }
        : null;
    },
    storage,
    logs: createPluginLogService(),
    hostInfo: () => ({ version: 'test', apiVersion: PLUGIN_API_VERSION, capabilities: [...HOST_CAPABILITIES] }),
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const appError = error instanceof AppError ? error : null;
    res.status(appError?.statusCode ?? 500).json({ success: false, error: { code: appError?.code, message: String((error as Error)?.message), details: appError?.details } });
  });
  const hostServer = http.createServer(app);
  await new Promise<void>((resolve) => hostServer.listen(0, '127.0.0.1', resolve));
  setPluginHostBaseUrl(`http://127.0.0.1:${(hostServer.address() as { port: number }).port}`);

  try {
    const pluginPort = await startPluginServer('notes-e2e', pluginDir, 'server.cjs');
    const addNote = async (text: string) => {
      const response = await fetch(`http://127.0.0.1:${pluginPort}/notes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      return { status: response.status, body: await response.json() as any };
    };

    const denied = await addNote('before grant');
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'PLUGIN_PERMISSION_DENIED');
    assert.equal(storage.get('notes-e2e', 'notes').exists, false);

    savePluginPermissions('notes-e2e', ['storage:server']);
    const saved = await addNote('after grant');
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.notes.map((note: { text: string }) => note.text), ['after grant']);
    assert.equal((storage.get('notes-e2e', 'notes').value as Array<{ text: string }>)[0].text, 'after grant');

    // Revoking takes effect on the very next call, without restarting the backend.
    savePluginPermissions('notes-e2e', []);
    assert.equal((await addNote('after revoke')).status, 403);
  } finally {
    await stopPluginServer('notes-e2e');
    await new Promise((resolve) => hostServer.close(resolve));
    await uninstallPlugin('notes-e2e');
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
