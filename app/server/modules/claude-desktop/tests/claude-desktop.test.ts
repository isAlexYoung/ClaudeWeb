import assert from 'node:assert/strict';
import fs from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

import { createDesktopRouter } from '@/modules/claude-desktop/claude-desktop.routes.js';
import { createDesktopService } from '@/modules/claude-desktop/claude-desktop.service.js';

test('Desktop status and close are idempotent without starting any application', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-desktop-test-'));
  try {
    const service = createDesktopService(home);
    const sid = 'b'.repeat(24);
    assert.deepEqual(JSON.parse((await service.status(sid)).body.toString()), { state: 'none' });
    assert.deepEqual(JSON.parse((await service.end(sid)).body.toString()), { ok: true });
    await service.shutdown();
    await assert.rejects(service.end('../other-session'));
    await assert.rejects(service.text({ sid, op: 'read' }));
    assert.equal(fs.readdirSync(home).length, 0);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('Desktop availability distinguishes a missing application from missing display dependencies', async (context) => {
  const service = createDesktopService(os.tmpdir());
  const installed = context.mock.method(service, 'installed', () => false);
  context.mock.method(service, 'available', async () => false);
  const app = express();
  app.use(createDesktopRouter(service));
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => { if (error) reject(error); else resolve(); });
  }));
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/available`;
  const missing = await fetch(url);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await missing.json(), { installed: false, available: false });

  installed.mock.mockImplementation(() => true);
  assert.deepEqual(await (await fetch(url)).json(), { installed: true, available: false });
});
