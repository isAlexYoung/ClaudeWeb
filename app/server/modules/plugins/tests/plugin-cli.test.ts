import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { AppError } from '@/shared/utils.js';

import { CLI_TOKEN_HEADER, createPluginCliRouter, writeCliToken } from '../plugin-cli.routes.js';

test('the CLI token file is replaced on each start and readable only by its owner', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-cli-token-'));
  const file = path.join(dir, 'nested', 'cli-token');
  try {
    const first = writeCliToken(file);
    const second = writeCliToken(file);
    assert.notEqual(first, second);
    assert.equal(fs.readFileSync(file, 'utf8').trim(), second);
    assert.ok(second.length >= 40);
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI router needs the token and registers or reloads dev plugins', async () => {
  const registered: unknown[] = [];
  const app = express();
  app.use('/api/plugin-cli', createPluginCliRouter({
    token: () => 'secret-token',
    list: () => [{ name: 'demo', displayName: 'Demo', version: '1.0.0', enabled: true, dev: true, devPath: '/src/demo' }],
    registerDev: async (directory) => {
      if (directory === '/missing') throw new AppError('No manifest.json in /missing', { code: 'PLUGIN_DEV_INVALID', statusCode: 400 });
      registered.push(directory);
      return { plugin: { name: 'demo', version: '1.0.0', devPath: directory as string } };
    },
    reloadDev: async (name) => name === 'demo',
  }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/plugin-cli`;
  const call = (method: string, route: string, token: string | null, body?: unknown) => fetch(`${base}${route}`, {
    method,
    headers: {
      ...(token === null ? {} : { [CLI_TOKEN_HEADER]: token }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    assert.equal((await call('GET', '/plugins', null)).status, 401);
    assert.equal((await call('GET', '/plugins', 'secret-tokeN')).status, 401);
    const listed = await call('GET', '/plugins', 'secret-token');
    assert.equal(listed.status, 200);
    assert.equal(((await listed.json()) as { plugins: Array<{ name: string }> }).plugins[0].name, 'demo');

    const dev = await call('POST', '/plugins/dev', 'secret-token', { path: '/src/demo' });
    assert.deepEqual(await dev.json(), { success: true, plugin: { name: 'demo', version: '1.0.0', devPath: '/src/demo' } });
    assert.deepEqual(registered, ['/src/demo']);

    const bad = await call('POST', '/plugins/dev', 'secret-token', { path: '/missing' });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: { code: string } }).error.code, 'PLUGIN_DEV_INVALID');

    assert.equal((await call('POST', '/plugins/demo/reload', 'secret-token')).status, 200);
    assert.equal((await call('POST', '/plugins/other/reload', 'secret-token')).status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
