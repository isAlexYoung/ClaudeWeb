import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { c as createTar } from 'tar';

import { AppError } from '@/shared/utils.js';

import { createPluginConfigService } from '../plugin-config.service.js';
import {
  compareSemver,
  computeDependencyState,
  effectiveConfigValues,
  isValidSemverRange,
  semverSatisfies,
  validateAndNormalizeConfigSchema,
  validateAndNormalizeDependencies,
  validateAndNormalizeProvides,
  validateConfigValues,
  type PluginConfigSchema,
} from '../plugin-ecosystem-contract.js';
import { createPluginEventService } from '../plugin-events.service.js';
import { createPluginHostApiRouter, type PluginAccess } from '../plugin-host-api.routes.js';
import { createPluginIndexService, normalizeIndexUrl, parsePluginIndex, PLUGIN_INDEX_FORMAT } from '../plugin-index.service.js';
import { createPluginLogService } from '../plugin-logs.service.js';
import { createPluginServiceBroker } from '../plugin-services.service.js';
import { describePluginSource, directoryNameForSource, extractPluginArchive, parsePluginSource } from '../plugin-sources.service.js';
import { createPluginStorageService } from '../plugin-storage.service.js';
import { createPluginTokenService } from '../plugin-token.service.js';
import { createPluginsService } from '../plugins.service.js';

const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const requireCjs = createRequire(import.meta.url);

// Isolate HOME before importing the registry, which binds ~/.claude-code-ui at module load.
const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-eco-home-'));
const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const {
  getPluginsConfig,
  getPluginsDir,
  installPluginFromSource,
  scanPlugins,
  uninstallPlugin,
  updatePluginFromGit,
  validateManifest,
} = await import('../plugin-registry.service.js');

process.on('exit', () => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(fixtureHome, { recursive: true, force: true });
});

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function writePlugin(dir: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
}

/** A `.tgz` the way `npm pack` makes it: everything under `package/`. */
async function packPlugin(manifest: Record<string, unknown>, files: Record<string, string> = {}): Promise<Buffer> {
  const root = makeTempDir('cw-eco-pack-');
  writePlugin(path.join(root, 'package'), manifest, files);
  const file = path.join(root, 'plugin.tgz');
  await createTar({ gzip: true, file, cwd: root, portable: true }, ['package']);
  return fs.readFileSync(file);
}

function schemaOf(raw: unknown): PluginConfigSchema {
  const result = validateAndNormalizeConfigSchema(raw);
  assert.ok(result.valid, result.valid ? '' : result.error);
  assert.ok(result.schema);
  return result.schema;
}

const WEBHOOK_SCHEMA = {
  type: 'object',
  required: ['url', 'token'],
  properties: {
    url: { type: 'string', format: 'uri', title: 'Webhook URL' },
    token: { type: 'string', 'x-secret': true, title: 'Token' },
    level: { type: 'integer', minimum: 0, maximum: 10, default: 3, 'x-widget': 'slider' },
    tags: { type: 'array', items: { type: 'string', enum: ['a', 'b', 'c'] }, maxItems: 2, default: ['a'] },
    color: { type: 'string', format: 'color', default: '#3366ff', 'x-widget': 'color' },
    mode: { enum: ['fast', 'slow'], default: 'fast' },
    retry: { type: 'object', properties: { times: { type: 'integer', minimum: 0, default: 1 }, backoff: { type: 'boolean' } } },
  },
};

// ---------------------------------------------------------------------------

test('semver ranges follow npm for the forms plugin authors use', () => {
  const cases: Array<[string, string, boolean]> = [
    ['1.4.0', '^1.2.0', true], ['2.0.0', '^1.2.0', false], ['0.2.5', '^0.2.3', true], ['0.3.0', '^0.2.3', false],
    ['0.0.3', '^0.0.3', true], ['0.0.4', '^0.0.3', false], ['1.2.9', '~1.2.3', true], ['1.3.0', '~1.2.3', false],
    ['1.9.0', '1.x', true], ['2.0.0', '1.x', false], ['2.1.0', '>=1 <3', true], ['3.0.0', '>=1 <3', false],
    ['1.5.0', '1.2.3 - 1.6', true], ['1.7.0', '1.2.3 - 1.6', false], ['4.0.0', '^1 || ^4', true], ['9.9.9', '*', true],
    ['1.0.0-beta.2', '>=1.0.0-beta.1', true], ['1.2.3', '1.2.3', true], ['1.2.4', '=1.2.3', false], ['1.2.4', '> 1.2.3', true],
  ];
  for (const [version, range, expected] of cases) assert.equal(semverSatisfies(version, range), expected, `${version} ${range}`);
  assert.equal(isValidSemverRange('^1.2'), true);
  assert.equal(isValidSemverRange('latest'), true);
  assert.equal(isValidSemverRange('one point two'), false);
  assert.equal(semverSatisfies('not-a-version', '*'), false);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha.10', '1.0.0-alpha.9'), 1);
  assert.equal(compareSemver('2.0.0', '10.0.0'), -1);
});

test('the SDK check applies the same configSchema, provides and dependencies rules as the host', () => {
  const sdk = requireCjs(path.join(repoRoot, 'packages/plugin-sdk/lib/ecosystem.cjs'));
  const schemas: unknown[] = [
    WEBHOOK_SCHEMA,
    { type: 'object', properties: { key: { type: 'string', 'x-secret': true, default: 'x' } } },
    { type: 'object', properties: { n: { type: 'number', default: 'nope' } } },
    { type: 'object', properties: { s: { type: 'number', 'x-widget': 'slider' } } },
    { type: 'object', properties: { o: { type: 'object', properties: { inner: { type: 'array', items: { enum: ['x'] } } } } } },
    { type: 'object', required: ['missing'], properties: { a: { type: 'boolean' } } },
    { type: 'object', properties: { 'bad-key': { type: 'string' } } },
    { type: 'object', properties: {} },
    'not an object',
  ];
  for (const schema of schemas) {
    assert.deepEqual(sdk.validateAndNormalizeConfigSchema(schema), validateAndNormalizeConfigSchema(schema), JSON.stringify(schema));
  }
  const manifests: Array<Record<string, unknown>> = [
    { name: 'a', version: '1.0.0', provides: ['x', { name: 'y', version: '2.0.0' }] },
    { name: 'a', provides: [{ name: 'y', server: true }] },
    { name: 'a', server: 'server.js', provides: [{ name: 'y', server: true, maxRequestBytes: 2_000_000 }] },
    { name: 'a', provides: ['x', 'x'] },
    { name: 'a', dependencies: { b: '^1.0.0', c: '>=2 <3' } },
    { name: 'a', dependencies: { a: '1.x' } },
    { name: 'a', dependencies: { b: 'banana' } },
  ];
  for (const manifest of manifests) {
    assert.deepEqual(sdk.validateAndNormalizeProvides(manifest), validateAndNormalizeProvides(manifest), JSON.stringify(manifest));
    assert.deepEqual(sdk.validateAndNormalizeDependencies(manifest), validateAndNormalizeDependencies(manifest), JSON.stringify(manifest));
  }
  for (const [version, range] of [['1.4.0', '^1.2.0'], ['0.3.0', '^0.2.3'], ['1.5.0', '1.2.3 - 1.6'], ['3.0.0', '>=1 <3']]) {
    assert.equal(sdk.semverSatisfies(version, range), semverSatisfies(version, range));
  }
});

test('configSchema is normalized for the form and values are checked against it', () => {
  const schema = schemaOf(WEBHOOK_SCHEMA);
  const token = schema.fields.find((field) => field.key === 'token')!;
  assert.equal(token.secret, true);
  assert.equal(token.required, true);
  assert.equal(schema.fields.find((field) => field.key === 'mode')!.type, 'string');
  assert.equal(schema.fields.find((field) => field.key === 'level')!.widget, 'slider');
  assert.equal(schema.fields.find((field) => field.key === 'retry')!.properties!.length, 2);

  assert.deepEqual(validateConfigValues(schema, { level: 4, tags: ['b', 'b'] }, { partial: true }), { valid: true, values: { level: 4, tags: ['b'] } });
  const refused = (input: Record<string, unknown>) => {
    const result = validateConfigValues(schema, input, { partial: true });
    assert.equal(result.valid, false, JSON.stringify(input));
    return result.valid ? '' : result.error;
  };
  assert.match(refused({ level: 11 }), /at most 10/);
  assert.match(refused({ level: 2.5 }), /whole number/);
  assert.match(refused({ url: 'not a url' }), /must be a URL/);
  assert.match(refused({ color: 'red' }), /color/);
  assert.match(refused({ tags: ['a', 'b', 'c'] }), /at most 2/);
  assert.match(refused({ tags: ['z'] }), /listed values/);
  assert.match(refused({ mode: 'medium' }), /listed values/);
  assert.match(refused({ retry: { times: -1 } }), /at least 0/);
  assert.match(refused({ unknown: 1 }), /Unknown setting/);
  // A whole set must contain the required settings; a patch need not.
  const whole = validateConfigValues(schema, { url: 'https://x.test' });
  assert.equal(whole.valid, false);
  assert.deepEqual(validateConfigValues(schema, { level: null }, { partial: true }), { valid: true, values: { level: null } });

  // Defaults fill in; values the schema no longer accepts fall back to the default.
  assert.deepEqual(effectiveConfigValues(schema, { level: 99, mode: 'slow' }), {
    level: 3, tags: ['a'], color: '#3366ff', mode: 'slow',
  });
});

test('settings keep secrets on the server: the browser only learns whether they are set', () => {
  const dataRoot = makeTempDir('cw-eco-config-');
  const schema = schemaOf(WEBHOOK_SCHEMA);
  const changes: unknown[] = [];
  const warnings: string[] = [];
  let now = 1000;
  const config = createPluginConfigService({
    getDataDir: (name) => { const dir = path.join(dataRoot, name); fs.mkdirSync(dir, { recursive: true }); return dir; },
    getSchema: (name) => (name === 'hook' ? schema : null),
    now: () => now,
    onChange: (change) => changes.push(change),
    onWarning: (_name, message) => warnings.push(message),
  });

  const empty = config.getPublic('hook');
  assert.deepEqual(empty.missingRequired, ['url', 'token']);
  assert.deepEqual(empty.secrets, { token: false });
  assert.equal(empty.values.level, 3);

  const saved = config.update('hook', { url: 'https://hooks.test/abc', token: 'sk-SECRET-123', level: 7 });
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.secrets, { token: true });
  assert.deepEqual(saved.missingRequired, []);
  assert.equal(JSON.stringify(saved).includes('sk-SECRET-123'), false);
  assert.equal(JSON.stringify(config.getPublic('hook')).includes('sk-SECRET-123'), false);
  assert.equal(config.getForBackend('hook').values.token, 'sk-SECRET-123');
  assert.deepEqual(changes, [{ pluginName: 'hook', revision: 1, keys: ['url', 'token', 'level'] }]);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dataRoot, 'hook', 'config.json')).mode & 0o777, 0o600);
  }

  // Leaving a setting out keeps it; null resets it; an empty secret removes it.
  now = 2000;
  const next = config.update('hook', { level: null, token: '' });
  assert.equal(next.values.level, 3);
  assert.equal(next.values.url, 'https://hooks.test/abc');
  assert.deepEqual(next.secrets, { token: false });
  assert.deepEqual(next.missingRequired, ['token']);
  assert.equal(next.updatedAt, 2000);
  assert.equal(config.getForBackend('hook').values.token, undefined);

  assert.throws(() => config.update('hook', { level: 'loud' }), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_CONFIG_INVALID');
  assert.throws(() => config.getPublic('nothing'), (error: unknown) => error instanceof AppError && error.statusCode === 404);

  // A file written by a newer ClaudeWeb is read but never overwritten.
  const file = path.join(dataRoot, 'hook', 'config.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 99, revision: 5, values: { level: 9 }, secrets: {} }));
  assert.equal(config.getPublic('hook').values.level, 9);
  assert.throws(() => config.update('hook', { level: 1 }), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_CONFIG_SCHEMA_NEWER');

  // A broken file is set aside and the settings start over.
  fs.writeFileSync(file, '{ not json');
  assert.equal(config.getPublic('hook').revision, 0);
  assert.equal(warnings.length, 1);
  assert.ok(fs.readdirSync(path.join(dataRoot, 'hook')).some((name) => name.startsWith('config.corrupt-')));
});

test('provides and dependencies are validated and dependency state is computed', () => {
  const provides = validateAndNormalizeProvides({ version: '2.3.0', server: 'server.js', provides: ['page', { name: 'api', server: true, maxRequestBytes: 1024 }] });
  assert.ok(provides.valid);
  assert.deepEqual(provides.provides, [
    { name: 'page', version: '2.3.0', description: null, server: false, maxRequestBytes: 65536 },
    { name: 'api', version: '2.3.0', description: null, server: true, maxRequestBytes: 1024 },
  ]);
  assert.equal(validateAndNormalizeProvides({ provides: [{ name: 'api', server: true }] }).valid, false);
  assert.equal(validateAndNormalizeDependencies({ name: 'a', dependencies: { a: '1' } }).valid, false);

  const state = computeDependencyState({ one: '^1.0.0', two: '^2.0.0', three: '*', four: '1.x' }, [
    { name: 'one', version: '1.5.0', enabled: true },
    { name: 'two', version: '1.9.0', enabled: true },
    { name: 'three', version: '0.1.0', enabled: false },
  ]);
  assert.deepEqual(state.map((item) => item.status), ['ok', 'version', 'disabled', 'missing']);
  assert.equal(state[1].installedVersion, '1.9.0');

  assert.equal(validateManifest({ name: 'x', displayName: 'X', configSchema: { type: 'object', properties: { k: { type: 'string', 'x-secret': true, default: 'leak' } } } }).valid, false);
  assert.equal(validateManifest({ name: 'x', displayName: 'X', dependencies: { y: 'banana' } }).valid, false);
  // Settings alone make a valid (backend-only) plugin.
  assert.equal(validateManifest({ name: 'x', displayName: 'X', server: 'server.js', configSchema: WEBHOOK_SCHEMA }).valid, true);
});

test('the host API gives a backend its settings, secrets included, and forwards service calls', async () => {
  const tokens = createPluginTokenService();
  const logs = createPluginLogService();
  const dataRoot = makeTempDir('cw-eco-hostapi-');
  const dataDir = (name: string) => { const dir = path.join(dataRoot, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
  const schema = schemaOf(WEBHOOK_SCHEMA);
  const config = createPluginConfigService({ getDataDir: dataDir, getSchema: (name) => (name === 'consumer' ? schema : null) });
  const events = createPluginEventService();

  // The provider's backend: answers /claudeweb-services/<service>/<method>.
  const received: Array<{ url: string; caller: string; secret: string; body: Record<string, unknown> }> = [];
  const provider = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      received.push({ url: req.url ?? '', caller: String(req.headers['x-claudeweb-caller']), secret: String(req.headers['x-plugin-secret-apikey'] ?? ''), body });
      if (req.url?.endsWith('/fail')) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'provider broke' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: { echo: body.args } }));
    });
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const providerPort = (provider.address() as { port: number }).port;
  let providerEnabled = true;
  const services = createPluginServiceBroker({
    listPlugins: () => [
      { name: 'provider', enabled: providerEnabled, provides: [{ name: 'quotes', version: '1.0.0', description: null, server: true, maxRequestBytes: 200 }] },
      { name: 'page-only', enabled: true, provides: [{ name: 'widgets', version: '1.0.0', description: null, server: false, maxRequestBytes: 65536 }] },
    ],
    prepareRpc: async () => ({ port: providerPort, secrets: { apiKey: 'k-1' } }),
    logs,
  });

  const access: Record<string, PluginAccess> = { consumer: { enabled: true, declared: [], granted: [], pending: [] } };
  const app = express();
  app.use(express.json());
  app.use('/api/plugin-host', createPluginHostApiRouter({
    resolveToken: (token) => tokens.resolve(token),
    getPluginAccess: (name) => access[name] ?? null,
    storage: createPluginStorageService({ getDataDir: dataDir }),
    logs,
    hostInfo: () => ({ version: 'test', apiVersion: 3, capabilities: ['host-api-v1', 'config-schema-v1', 'services-v1'] }),
    events,
    config,
    services,
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const appError = error instanceof AppError ? error : null;
    res.status(appError?.statusCode ?? 500).json({ success: false, error: { code: appError?.code, message: String((error as Error)?.message) } });
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/plugin-host/v1`;
  const token = tokens.issue('consumer');
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() as any };
  };

  try {
    const saved = await call('PUT', '/config', { values: { url: 'https://h.test', token: 'shh' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.values.token, 'shh');
    assert.equal((await call('GET', '/config')).body.values.token, 'shh');
    assert.equal((await call('PUT', '/config', { values: { level: 100 } })).body.error.code, 'PLUGIN_CONFIG_INVALID');

    assert.deepEqual((await call('GET', '/services/quotes')).body, { name: 'quotes', available: true, provider: 'provider', version: '1.0.0', server: true, description: null });
    const answered = await call('POST', '/services/quotes/random', { args: { n: 2 } });
    assert.deepEqual(answered.body, { service: 'quotes', provider: 'provider', method: 'random', result: { echo: { n: 2 } } });
    assert.deepEqual(received[0], {
      url: '/claudeweb-services/quotes/random',
      caller: 'consumer',
      secret: 'k-1',
      body: { service: 'quotes', method: 'random', args: { n: 2 }, caller: 'consumer' },
    });
    assert.equal((await call('POST', '/services/quotes/random', { args: 'x'.repeat(300) })).body.error.code, 'PLUGIN_SERVICE_TOO_LARGE');
    const failed = await call('POST', '/services/quotes/fail', {});
    assert.equal(failed.status, 502);
    assert.match(failed.body.error.message, /provider broke/);
    // A page-only service, and a provider that is turned off, are unavailable to backends.
    assert.equal((await call('POST', '/services/widgets/get', {})).status, 503);
    providerEnabled = false;
    assert.equal((await call('GET', '/services/quotes')).body.available, false);
    assert.equal((await call('POST', '/services/quotes/random', {})).status, 503);
    assert.equal((await call('GET', '/services/bad%20name')).status, 400);

    // The plugin's own settings changes arrive on its event stream as `event: host`.
    const controller = new AbortController();
    const stream = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 5000;
      while (!text.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    };
    await readUntil('event: ready');
    config.update('consumer', { level: 5 });
    await readUntil('event: host');
    controller.abort();
    const frame = /event: host\ndata: (.*)\n/.exec(text);
    assert.ok(frame, text);
    assert.deepEqual(JSON.parse(frame[1]), { type: 'config:changed', revision: 2, keys: ['level'] });
  } finally {
    server.close();
    provider.close();
  }
});

test('install sources: git refs, sub-directories and npm specs', () => {
  assert.deepEqual(parsePluginSource('https://github.com/o/r#v1.2.0'), { kind: 'git', url: 'https://github.com/o/r', ref: 'v1.2.0', directory: null });
  assert.deepEqual(parsePluginSource('git+https://github.com/o/r.git', { directory: './plugins/a/' }), {
    kind: 'git', url: 'https://github.com/o/r.git', ref: null, directory: 'plugins/a',
  });
  assert.deepEqual(parsePluginSource('npm:@scope/pkg@^1.2.0'), { kind: 'npm', spec: '@scope/pkg@^1.2.0', package: '@scope/pkg', range: '^1.2.0' });
  assert.deepEqual(parsePluginSource('npm:cw-plugin'), { kind: 'npm', spec: 'cw-plugin', package: 'cw-plugin', range: null });
  assert.deepEqual(parsePluginSource('npm:cw-plugin@next'), { kind: 'npm', spec: 'cw-plugin@next', package: 'cw-plugin', range: 'next' });
  const refusals: Array<[string, Record<string, unknown>?]> = [
    ['http://github.com/o/r'], ['file:///etc'], ['-oProxyCommand=x'], ['https://github.com/o/r#a..b'],
    ['npm:Not A Name'], ['npm:pkg@!!'], ['https://github.com/o/r', { directory: '../up' }], ['https://github.com/o/r', { directory: '/abs' }],
  ];
  for (const [input, options] of refusals) {
    assert.throws(() => parsePluginSource(input, options), AppError, input);
  }
  // The registry's own callers (and stored sources) may use other git transports.
  assert.equal(parsePluginSource('http://127.0.0.1:9/acme/p.git', { anyGitScheme: true }).kind, 'git');
  assert.throws(() => parsePluginSource('-oProxyCommand=x', { anyGitScheme: true }), AppError);
  assert.equal(describePluginSource(parsePluginSource('https://github.com/o/r#v1', { directory: 'plugins/a' })), 'https://github.com/o/r#v1 (plugins/a)');
  assert.equal(directoryNameForSource(parsePluginSource('https://github.com/o/my-plugin.git')), 'my-plugin');
  assert.equal(directoryNameForSource(parsePluginSource('https://github.com/o/r', { directory: 'plugins/quote-board' })), 'quote-board');
  assert.equal(directoryNameForSource(parsePluginSource('npm:x')), null);
});

test('plugin archives unpack files and folders only, from the root or one top-level folder', async () => {
  const work = makeTempDir('cw-eco-archive-');
  const archive = path.join(work, 'a.tgz');
  fs.writeFileSync(archive, await packPlugin({ name: 'packed', displayName: 'Packed', entry: 'index.js' }, { 'index.js': 'export {}', 'lib/x.js': '1' }));
  const root = await extractPluginArchive(archive, path.join(work, 'out'));
  assert.equal(path.basename(root), 'package');
  assert.ok(fs.existsSync(path.join(root, 'lib', 'x.js')));

  const flat = makeTempDir('cw-eco-flat-');
  writePlugin(flat, { name: 'flat', displayName: 'Flat', entry: 'index.js' }, { 'index.js': '' });
  const flatArchive = path.join(work, 'flat.tgz');
  await createTar({ gzip: true, file: flatArchive, cwd: flat, portable: true }, ['manifest.json', 'index.js']);
  assert.equal(await extractPluginArchive(flatArchive, path.join(work, 'flat-out')), path.join(work, 'flat-out'));

  const garbage = path.join(work, 'garbage.tgz');
  fs.writeFileSync(garbage, 'this is not a tarball');
  await assert.rejects(extractPluginArchive(garbage, path.join(work, 'g')), (error: unknown) => error instanceof AppError);

  const noManifest = makeTempDir('cw-eco-nomanifest-');
  fs.writeFileSync(path.join(noManifest, 'readme.txt'), 'hi');
  const noManifestArchive = path.join(work, 'nomanifest.tgz');
  await createTar({ gzip: true, file: noManifestArchive, cwd: noManifest, portable: true }, ['readme.txt']);
  await assert.rejects(extractPluginArchive(noManifestArchive, path.join(work, 'n')), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_SOURCE_NO_MANIFEST');
});

test('an uploaded archive installs through staging and remembers its source', async () => {
  const upload = await packPlugin({
    name: 'uploaded-hook',
    displayName: 'Uploaded hook',
    version: '1.0.0',
    minPluginApi: 3,
    server: 'server.cjs',
    configSchema: WEBHOOK_SCHEMA,
    provides: [{ name: 'hooks', server: true }],
    dependencies: { 'not-installed': '^1.0.0' },
  }, { 'server.cjs': '' });
  const manifest = await installPluginFromSource(null, { upload, filename: '../../evil/uploaded-hook-1.0.0.tgz' });
  assert.equal(manifest.name, 'uploaded-hook');
  const scanned = scanPlugins().find((plugin: { name: string }) => plugin.name === 'uploaded-hook');
  assert.ok(scanned);
  assert.deepEqual(scanned.source, { kind: 'archive', filename: 'uploaded-hook-1.0.0.tgz' });
  assert.equal(scanned.sourceLabel, 'upload: uploaded-hook-1.0.0.tgz');
  assert.equal(scanned.configSchema?.fields.length, 7);
  assert.equal(scanned.provides[0].name, 'hooks');
  assert.deepEqual(scanned.dependencyState, [{ name: 'not-installed', range: '^1.0.0', status: 'missing', installedVersion: null }]);
  assert.deepEqual(scanned.slots, []);
  assert.equal(getPluginsConfig()['uploaded-hook'].source.kind, 'archive');
  // Nothing is left in staging, and an archive install is updated by uploading again.
  assert.equal(fs.readdirSync(getPluginsDir()).some((name: string) => name.startsWith('.tmp-')), false);
  await assert.rejects(updatePluginFromGit('uploaded-hook'), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_NOT_UPDATABLE');
  await assert.rejects(installPluginFromSource(null, { upload, filename: 'again.tgz' }), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_ALREADY_INSTALLED');
  const invalid = await packPlugin({ name: 'bad-config', displayName: 'Bad', server: 's.cjs', configSchema: { type: 'object', properties: { k: { type: 'string', 'x-secret': true, default: 'leak' } } } }, { 's.cjs': '' });
  await assert.rejects(installPluginFromSource(null, { upload: invalid }), (error: unknown) => error instanceof AppError && error.code === 'INVALID_PLUGIN_MANIFEST');
  await uninstallPlugin('uploaded-hook');
});

function indexDocument(plugins: unknown[], name = 'Test index') {
  return JSON.stringify({ format: PLUGIN_INDEX_FORMAT, name, plugins });
}

test('plugin indexes are parsed strictly and merged with what is installed', async () => {
  assert.throws(() => normalizeIndexUrl('http://example.com/index.json'), AppError);
  assert.throws(() => normalizeIndexUrl('https://user:pw@example.com/i.json'), AppError);
  assert.equal(normalizeIndexUrl('http://localhost:8080/i.json'), 'http://localhost:8080/i.json');
  assert.throws(() => parsePluginIndex({ plugins: [] }), /not a plugin index/);
  const parsed = parsePluginIndex(JSON.parse(indexDocument([
    { name: 'good', source: 'https://github.com/o/good', version: '1.0.0', tags: ['ok', 'Bad Tag'], icon: 'javascript:alert(1)', homepage: 'http://insecure.test' },
    { name: 'good', source: 'https://github.com/o/dupe', version: '9.0.0' },
    { name: 'bad source', source: 'https://github.com/o/x', version: '1.0.0' },
    { name: 'no-version', source: 'https://github.com/o/x' },
    { name: 'file', source: 'file:///etc/passwd', version: '1.0.0' },
  ])));
  assert.equal(parsed.entries.length, 1);
  assert.deepEqual(parsed.entries[0].tags, ['ok']);
  assert.equal(parsed.entries[0].icon, null);
  assert.equal(parsed.entries[0].homepage, null);

  const documents: Record<string, string> = {
    'https://one.test/index.json': indexDocument([
      { name: 'board', displayName: { en: 'Board', 'zh-CN': '看板' }, source: 'https://github.com/o/r', directory: 'plugins/board', version: '1.2.0', dependencies: { service: '^1.0.0', ghost: '*' } },
      { name: 'service', source: 'npm:cw-service@^1.0.0', version: '1.1.0' },
      { name: 'future', source: 'https://github.com/o/f', version: '1.0.0', minPluginApi: 99 },
    ], 'One'),
    'https://two.test/index.json': indexDocument([{ name: 'board', source: 'https://github.com/other/board', version: '5.0.0' }], 'Two'),
  };
  let failing = false;
  let fetches = 0;
  const fetchStub = (async (input: string | URL) => {
    fetches += 1;
    const url = String(input);
    if (failing) return new Response('down', { status: 503 });
    return documents[url] ? new Response(documents[url], { status: 200 }) : new Response('missing', { status: 404 });
  }) as typeof fetch;
  let saved: string[] = [];
  let now = 0;
  const installed = [{ name: 'board', version: '1.0.0' }];
  const index = createPluginIndexService({
    readUrls: () => saved,
    saveUrls: (urls) => { saved = urls; },
    listInstalled: () => installed,
    hostApiVersion: 3,
    fetch: fetchStub,
    now: () => now,
  });

  await assert.rejects(index.add('https://none.test/index.json'), (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_INDEX_UNAVAILABLE');
  assert.deepEqual(saved, []);
  assert.deepEqual(await index.add('https://one.test/index.json'), { url: 'https://one.test/index.json', added: true });
  assert.deepEqual(await index.add('https://one.test/index.json'), { url: 'https://one.test/index.json', added: false });
  await index.add('https://two.test/index.json');

  const listing = await index.list();
  assert.deepEqual(listing.indexes.map((item) => [item.name, item.ok, item.count]), [['One', true, 3], ['Two', true, 1]]);
  const board = listing.plugins.find((plugin) => plugin.name === 'board')!;
  // The first index the user added wins for a name both list.
  assert.equal(board.version, '1.2.0');
  assert.equal(board.directory, 'plugins/board');
  assert.equal(board.installedVersion, '1.0.0');
  assert.equal(board.updateAvailable, true);
  assert.deepEqual(board.missingDependencies, [{ name: 'service', range: '^1.0.0', available: true }, { name: 'ghost', range: '*', available: false }]);
  assert.equal(listing.plugins.find((plugin) => plugin.name === 'future')!.compatible, false);

  // Cached for ten minutes; a failed refresh keeps the last good copy and says why.
  const before = fetches;
  await index.list();
  assert.equal(fetches, before);
  failing = true;
  now = 11 * 60 * 1000;
  const stale = await index.list();
  assert.equal(stale.indexes[0].ok, false);
  assert.equal(stale.indexes[0].error, 'HTTP 503');
  assert.equal(stale.plugins.length, 3);
  failing = false;

  assert.equal((await index.find('service')).entry.source, 'npm:cw-service@^1.0.0');
  assert.equal((await index.find('board', 'https://two.test/index.json')).entry.version, '5.0.0');
  await assert.rejects(index.find('nobody'), (error: unknown) => error instanceof AppError && error.statusCode === 404);
  assert.deepEqual(index.remove('https://two.test/index.json'), { url: 'https://two.test/index.json', removed: true });
  assert.deepEqual(saved, ['https://one.test/index.json']);
});

test('installing from an index installs new plugins and replaces older ones', async () => {
  const calls: unknown[] = [];
  let installedVersion: string | null = null;
  let running = false;
  const entry = { name: 'board', source: 'https://github.com/o/r', directory: 'plugins/board', version: '1.2.0' };
  const service = createPluginsService({
    scanPlugins: () => (installedVersion
      ? [{ name: 'board', dirName: 'board', version: installedVersion, server: 'server.js', enabled: true, dependencyState: [{ name: 'service', range: '^1.0.0', status: 'missing', installedVersion: null }] }]
      : []),
    readConfig: () => ({}),
    saveConfig: () => undefined,
    getPluginDirectory: () => '/plugins/board',
    resolveAsset: () => null,
    assetIsFile: () => false,
    contentType: () => 'text/plain',
    install: async (source, options) => { calls.push(['install', source, options]); installedVersion = '1.0.0'; return { name: 'board', dirName: 'board', version: '1.0.0', server: 'server.js' }; },
    replace: async (name, source, options) => { calls.push(['replace', name, source, options]); installedVersion = '1.2.0'; return { name: 'board', dirName: 'board', version: '1.2.0', server: 'server.js' }; },
    update: async () => ({ name: 'board', dirName: 'board' }),
    uninstall: async () => undefined,
    startServer: async () => { calls.push('start'); running = true; return 4000; },
    stopServer: async () => { calls.push('stop'); running = false; },
    getServerPort: () => undefined,
    isServerRunning: () => running,
    logError: () => undefined,
    index: {
      urls: () => ['https://one.test/index.json'],
      add: async () => ({ url: '', added: false }),
      remove: () => ({ url: '', removed: false }),
      list: async () => ({ indexes: [], plugins: [] }),
      find: async (name: string) => {
        if (name !== 'board') throw new AppError('none', { code: 'PLUGIN_INDEX_ENTRY_NOT_FOUND', statusCode: 404 });
        return { entry: { ...entry, displayName: 'Board', description: '', icon: null, minPluginApi: 1, permissions: [], tags: [], author: null, homepage: null, dependencies: {} }, indexUrl: 'https://one.test/index.json' };
      },
    } as never,
  });

  const fresh = await service.installFromIndex('board', undefined);
  assert.equal(fresh.updated, false);
  // An entry without a pin is fetched as listed, with nothing to check.
  assert.deepEqual(calls[0], ['install', 'https://github.com/o/r', { directory: 'plugins/board', expect: {} }]);
  assert.deepEqual(fresh.missingDependencies, [{ name: 'service', range: '^1.0.0', status: 'missing', installedVersion: null }]);

  running = true;
  calls.length = 0;
  const updated = await service.installFromIndex('board', 'https://one.test/index.json');
  assert.equal(updated.updated, true);
  assert.deepEqual(calls, ['stop', ['replace', 'board', 'https://github.com/o/r', { directory: 'plugins/board', expect: {} }], 'start']);
  await assert.rejects(service.installFromIndex('nobody', undefined), (error: unknown) => error instanceof AppError && error.statusCode === 404);
  await assert.rejects(service.installFromIndex('../evil', undefined), AppError);
  calls.length = 0;
  for (const typed of ['http://github.com/o/r', 'file:///etc', '']) {
    await assert.rejects(service.install(typed), (error: unknown) => error instanceof AppError && error.code === 'INVALID_PLUGIN_URL', typed);
  }
  assert.deepEqual(calls, []);
});
