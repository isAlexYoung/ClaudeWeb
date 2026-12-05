import assert from 'node:assert/strict';
import test from 'node:test';

import { AppError } from '@/shared/utils.js';

import { createPluginIndexService, PLUGIN_INDEX_FORMAT } from '../plugin-index.service.js';
import { createPluginsService, type PluginInstallReview } from '../plugins.service.js';

const INDEX = 'https://one.test/index.json';
const BROKEN = 'https://down.test/index.json';

function indexService() {
  const documents: Record<string, string> = {
    [INDEX]: JSON.stringify({
      format: PLUGIN_INDEX_FORMAT,
      name: 'One',
      plugins: [
        { name: 'quote-service', source: 'npm:cw-quote-service@^1.0.0', version: '1.2.0' },
        { name: 'future', source: 'https://github.com/o/future', version: '1.0.0', minPluginApi: 99 },
      ],
    }),
  };
  return createPluginIndexService({
    readUrls: () => [BROKEN, INDEX],
    saveUrls: () => undefined,
    listInstalled: () => [],
    hostApiVersion: 3,
    fetch: (async (input: string | URL) => {
      const body = documents[String(input)];
      return body ? new Response(body, { status: 200 }) : new Response('down', { status: 503 });
    }) as typeof fetch,
  });
}

test('an index offers a missing dependency only in a version that fits the range and the host', async () => {
  const index = indexService();
  assert.deepEqual(await index.offer('quote-service', '^1.0.0'), { indexUrl: INDEX, version: '1.2.0' });
  assert.equal(await index.offer('quote-service', '^2.0.0'), null);
  assert.equal(await index.offer('future', '*'), null);
  assert.equal(await index.offer('nobody', '*'), null);
});

type Scanned = { name: string; displayName?: string; enabled?: boolean; dependencies?: Record<string, string> };

function service(installed: Scanned[], removed: string[] = []) {
  const review: PluginInstallReview = {
    id: 'review-1',
    expiresAt: Date.now() + 60_000,
    source: 'https://github.com/o/board',
    plugin: { name: 'quote-board', permissions: [] },
    build: { installsDependencies: false, buildScript: null },
    dependencies: [
      { name: 'quote-service', range: '^1.0.0', status: 'missing' },
      { name: 'quote-extras', range: '^3.0.0', status: 'version' },
      { name: 'theme-pack', range: '*', status: 'disabled' },
    ],
  };
  return createPluginsService({
    scanPlugins: () => installed.map((plugin) => ({ dirName: plugin.name, version: '1.0.0', ...plugin })) as never,
    readConfig: () => ({}),
    saveConfig: () => undefined,
    getPluginDirectory: () => null,
    resolveAsset: () => null,
    assetIsFile: () => false,
    contentType: () => 'text/plain',
    install: async () => ({}),
    update: async () => ({}),
    review: async () => review,
    installReviewed: async () => ({}),
    discardReview: async () => true,
    uninstall: async (name) => { removed.push(name); },
    startServer: async () => 0,
    stopServer: async () => undefined,
    getServerPort: () => undefined,
    isServerRunning: () => false,
    logError: () => undefined,
    index: indexService(),
  });
}

test('the install confirmation says which missing dependencies an index can install too', async () => {
  const reviewed = await service([]).reviewInstall('https://github.com/o/board');
  assert.deepEqual(reviewed.dependencies, [
    { name: 'quote-service', range: '^1.0.0', status: 'missing', offer: { indexUrl: INDEX, version: '1.2.0' } },
    // Not in any index: nothing to offer.
    { name: 'quote-extras', range: '^3.0.0', status: 'version', offer: null },
    // Installed but turned off: the user turns it on, nothing is installed.
    { name: 'theme-pack', range: '*', status: 'disabled' },
  ]);
});

test('uninstalling a plugin that enabled plugins depend on needs force', async () => {
  const removed: string[] = [];
  const plugins = service([
    { name: 'quote-service', enabled: true },
    { name: 'quote-board', displayName: 'Quote Board', enabled: true, dependencies: { 'quote-service': '^1.0.0' } },
    { name: 'idle', enabled: false, dependencies: { 'quote-service': '*' } },
  ], removed);
  await assert.rejects(plugins.uninstall('quote-service'), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'PLUGIN_REQUIRED');
    assert.equal(error.statusCode, 409);
    assert.deepEqual((error.details as { dependents: unknown }).dependents, [{ name: 'quote-board', displayName: 'Quote Board' }]);
    return true;
  });
  assert.deepEqual(removed, []);
  assert.deepEqual(await plugins.uninstall('quote-service', { force: true }), { success: true, name: 'quote-service' });
  // Nothing depends on the board itself.
  await plugins.uninstall('quote-board');
  assert.deepEqual(removed, ['quote-service', 'quote-board']);
});
