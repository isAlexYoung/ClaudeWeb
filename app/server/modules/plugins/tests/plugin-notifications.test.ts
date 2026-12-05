import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { AppError } from '@/shared/utils.js';

import { createPluginHostApiRouter, type PluginAccess } from '../plugin-host-api.routes.js';
import { createPluginLogService } from '../plugin-logs.service.js';
import {
  createPluginNotificationService,
  NOTIFICATIONS_PER_MINUTE,
  type PluginNotificationMessage,
} from '../plugin-notifications.service.js';
import { createPluginStorageService } from '../plugin-storage.service.js';
import { createPluginTokenService } from '../plugin-token.service.js';

const isError = (code: string) => (error: unknown) => error instanceof AppError && error.code === code;

function setup(options: { owner?: number | null } = {}) {
  let clock = 1_000_000;
  const delivered: Array<{ userId: number; message: PluginNotificationMessage }> = [];
  const logs = createPluginLogService();
  const service = createPluginNotificationService({
    deliver: (userId, message) => { delivered.push({ userId, message }); },
    ownerUserId: () => (options.owner === undefined ? 7 : options.owner),
    pluginLabel: (name) => (name === 'build-watch' ? 'Build Watch' : name),
    logs,
    now: () => clock,
  });
  return { service, delivered, logs, advance: (ms: number) => { clock += ms; } };
}

test('a plugin notification is cleaned up, labelled with the plugin and logged', () => {
  const { service, delivered, logs } = setup();
  assert.deepEqual(service.send('build-watch', {
    title: '  Build\nfailed ',
    body: '3 tests\tfailed\n\nin api/',
    sessionId: ' app-1 ',
    tag: 'ci:main',
  }), { sent: true });
  assert.deepEqual(delivered, [{
    userId: 7,
    message: { pluginName: 'build-watch', pluginLabel: 'Build Watch', title: 'Build failed', message: '3 tests failed in api/', sessionId: 'app-1', tag: 'ci:main' },
  }]);
  assert.ok(logs.list('build-watch').some((entry) => entry.text === 'Notification sent: Build failed — 3 tests failed in api/'));

  service.send('build-watch', { body: 'Done', title: '' });
  assert.deepEqual(delivered[1].message, { pluginName: 'build-watch', pluginLabel: 'Build Watch', title: null, message: 'Done', sessionId: null, tag: null });
});

test('bad notifications are refused before anything is sent', () => {
  const { service, delivered } = setup();
  const invalid = isError('INVALID_PLUGIN_NOTIFICATION');
  assert.throws(() => service.send('demo', null), invalid);
  assert.throws(() => service.send('demo', []), invalid);
  assert.throws(() => service.send('demo', {}), invalid);
  assert.throws(() => service.send('demo', { body: ' \n ' }), invalid);
  assert.throws(() => service.send('demo', { body: 42 }), invalid);
  assert.throws(() => service.send('demo', { body: 'x'.repeat(301) }), invalid);
  assert.throws(() => service.send('demo', { body: 'ok', title: 'x'.repeat(81) }), invalid);
  assert.throws(() => service.send('demo', { body: 'ok', tag: 'has space' }), invalid);
  assert.throws(() => service.send('demo', { body: 'ok', sessionId: 5 }), invalid);
  assert.equal(delivered.length, 0);
  assert.throws(() => setup({ owner: null }).service.send('demo', { body: 'ok' }), isError('PLUGIN_NOTIFICATION_NO_USER'));
});

test('each plugin may send a limited number of notifications a minute', () => {
  const { service, delivered, advance } = setup();
  for (let index = 0; index < NOTIFICATIONS_PER_MINUTE; index += 1) service.send('chatty', { body: `#${index}` });
  assert.throws(() => service.send('chatty', { body: 'one more' }), isError('PLUGIN_NOTIFICATION_LIMIT'));
  // Another plugin has its own allowance.
  service.send('quiet', { body: 'hello' });
  advance(60_001);
  service.send('chatty', { body: 'later' });
  assert.equal(delivered.length, NOTIFICATIONS_PER_MINUTE + 2);
  service.reset('chatty');
});

test('the host API sends notifications only for plugins holding the permission', async () => {
  const { service, delivered } = setup();
  const tokens = createPluginTokenService();
  const granted = tokens.issue('build-watch');
  const denied = tokens.issue('other');
  const access: Record<string, PluginAccess> = {
    'build-watch': { enabled: true, declared: ['notifications'], granted: ['notifications'], pending: [] },
    other: { enabled: true, declared: ['notifications'], granted: [], pending: ['notifications'] },
  };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-notify-'));
  const app = express();
  app.use(express.json());
  app.use('/api/plugin-host', createPluginHostApiRouter({
    resolveToken: (token) => tokens.resolve(token),
    getPluginAccess: (name) => access[name] ?? null,
    storage: createPluginStorageService({ getDataDir: () => dataDir }),
    logs: createPluginLogService(),
    hostInfo: () => ({ version: '9.9.9', apiVersion: 3, capabilities: [] }),
    notifications: service,
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = error instanceof AppError ? error.statusCode : 500;
    res.status(status).json({ success: false, error: { code: error instanceof AppError ? error.code : 'ERR' } });
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/plugin-host/v1`;
  const send = (token: string, body: unknown) => fetch(`${base}/notifications`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  try {
    const ok = await send(granted, { body: 'Nightly report is ready' });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { sent: true });
    assert.equal((await send(denied, { body: 'hi' })).status, 403);
    const bad = await send(granted, { title: 'no body' });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: { code: string } }).error.code, 'INVALID_PLUGIN_NOTIFICATION');
    assert.deepEqual(delivered.map((entry) => entry.message.message), ['Nightly report is ready']);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
