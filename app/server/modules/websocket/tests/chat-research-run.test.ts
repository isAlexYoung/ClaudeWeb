import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import express from 'express';

import { closeConnection, getConnection, initializeDatabase, researchPlansDb, sessionsDb } from '@/modules/database/index.js';
import { providerRuntimeService as runtime } from '@/modules/providers/index.js';
import { initializeResearch, researchRoutes } from '@/modules/research/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import type { ProviderRuntimeWriter, ResearchArtifact, ResearchPlan } from '@/shared/types.js';
import { WORKSPACES_ROOT } from '@/shared/utils.js';

test('research chat admission, browser disconnect, detached turn, stale edit and second-device stop', async t => {
  const dir = await mkdtemp(join(WORKSPACES_ROOT, 'cw-research-ws-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(dir, 'db.sqlite');
  await writeFile(process.env.DATABASE_PATH, '');
  const app = express();
  app.use(express.json());
  app.use('/plans-test', (req, _res, next) => { Object.assign(req, { user: { id: 1 } }); next(); }, researchRoutes);
  const server = app.listen(0, '127.0.0.1');
  try {
    await initializeDatabase();
    getConnection().prepare("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'test', 'x')").run();
    const sessionId = 'web-research';
    sessionsDb.createAppSession(sessionId, 'claude', dir);
    const writers: ProviderRuntimeWriter[] = [];
    const finish: (() => void)[] = [];
    const calls: Record<string, unknown>[] = [];
    t.mock.method(runtime, 'hasRuntime', () => true);
    t.mock.method(runtime, 'hasBackgroundWork', () => false);
    t.mock.method(runtime, 'abort', async () => true);
    t.mock.method(runtime, 'run', async (_provider: string, _command: string, options: Record<string, unknown>, writer: ProviderRuntimeWriter) => {
      calls.push(options);
      writers.push(writer);
      await new Promise<void>(resolve => finish.push(resolve));
      writer.send({ provider: 'claude', sessionId, kind: 'text', role: 'assistant', content: 'Finished' });
      writer.send({ provider: 'claude', sessionId, kind: 'complete', exitCode: 0 });
    });
    initializeResearch();
    function device() {
      const socket = Object.assign(new EventEmitter(), { readyState: 1, send: () => {} });
      handleChatConnection(socket as never, { user: { id: 1 } } as never, { runtime });
      return socket;
    }
    const a = device();
    const b = device();
    const seed = { settings: { background: true }, steps: ['one','two','three'].map(id => ({ id, title: id, expectedOutputs: id === 'one' ? ['notes.md'] : [] })) };
    const payload = JSON.stringify({ type: 'chat.send', sessionId, content: 'Start', options: {
      permissionMode: 'default', toolsSettings: { disallowedTools: ['WebSearch'] },
      researchStep: { stepId: 'one', revision: 0, mode: 'continuous', zh: true, seed },
    } });
    a.emit('message', payload);
    b.emit('message', payload);
    async function waitFor(count: number) {
      for (let i = 0; i < 150 && finish.length < count; i++) await delay(20);
      assert.equal(finish.length, count);
    }
    await waitFor(1);
    const first = researchPlansDb.read(1, sessionId)!;
    a.readyState = 3;
    a.emit('close');
    await writeFile(join(dir, 'notes.md'), 'Version one');
    finish[0]();
    await waitFor(2);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].researchStep, undefined);
    assert.deepEqual(calls[1].toolsSettings, { disallowedTools: ['WebSearch'] });
    assert.match(String(calls[1].systemPromptAppend), /Focus on step "two"/);
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const url = 'http://127.0.0.1:' + addr.port + '/plans-test/plans/' + sessionId;
    const outputs = await fetch(url.replace('/plans/', '/sessions/') + '/outputs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: ['notes.md', '../outside', 'missing.pdf'] }),
    });
    assert.equal(outputs.status, 200);
    assert.deepEqual(await outputs.json(), { paths: ['notes.md'] });
    const read = async () => (await (await fetch(url)).json() as { plan: ResearchPlan }).plan;
    const second = await read();
    assert.equal((await fetch(url + '?after=' + second.updatedAt)).status, 204);
    assert.equal((await fetch(url + '/settings?revision=' + first.updatedAt, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ background: false }),
    })).status, 409);
    assert.equal(second.activeStepId, 'two');
    assert.equal((await fetch(url + '?revision=' + first.updatedAt, { method: 'DELETE' })).status, 409);
    const stop = (attempt: string) => fetch(url + '/stop-run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attempt }),
    });
    assert.equal((await stop(first.execution!.id)).status, 409);
    assert.equal((await stop(second.execution!.id)).status, 200);
    finish[1]();
    await delay(40);
    b.emit('message', payload);
    await delay(40);
    assert.equal(calls.length, 2);
    assert.equal((await read()).steps[1].status, 'paused');
    const revision = (await read()).updatedAt;
    const versions = await (await fetch(url + '/versions')).json() as ResearchArtifact[];
    assert.equal(versions.length, 1);
    const versionUrl = url + '/versions/' + versions[0].id;
    assert.equal(await (await fetch(versionUrl)).text(), 'Version one');
    await writeFile(join(dir, 'notes.md'), 'User edit');
    const current = await (await fetch(versionUrl + '/current')).json() as {sha:string;text:string};
    assert.equal(current.text, 'User edit');
    const restore = (expected: string) => fetch(versionUrl + '/restore?revision=' + revision, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({expected}),
    });
    assert.equal((await restore(versions[0].sha)).status,409);
    assert.equal((await restore(current.sha)).status,200);
    assert.equal((await fetch(url + '/scan?revision=' + revision, {method:'POST'})).status,409);
    assert.equal((await fetch(url + '/scan?revision=' + (await read()).updatedAt, {method:'POST'})).status,200);
    // A plain composer turn must persist task events before completion, even after disconnect.
    const free = 'ordinary-research';
    sessionsDb.createAppSession(free,'claude',dir);
    b.emit('message',JSON.stringify({type:'chat.send',sessionId:free,content:'Analyze this dataset',
      options:{researchAuto:{zh:true,background:true}}}));
    await waitFor(3);
    assert.equal(calls[2].researchAuto,undefined);
    assert.match(String(calls[2].systemPromptAppend),/数据盘点与质量审计/);
    const view = async () => (await (await fetch(url.replace(sessionId,free))).json() as {plan:ResearchPlan}).plan;
    const send = (toolId:string,status:string,failed=false) => {
      const todos = [{content:'数据盘点与质量审计',status},{content:'数据清洗与特征整理',status:'pending'}];
      writers[2].send({kind:'tool_use',toolName:'TodoWrite',toolInput:{todos},toolId});
      writers[2].send({kind:'tool_result',toolId,isError:failed});
    };
    send('a','completed',true);
    assert.equal(await view(),null);
    send('b','in_progress');
    assert.equal((await view()).steps[0].status,'running');
    b.emit('close');
    send('c','completed');
    finish[2]();
    await delay(30);
    const seen = await view();
    assert.equal(seen.templateId,'data-analysis');
    assert.equal(seen.steps.length,5);
    assert.deepEqual(seen.steps.map(s=>s.status),['completed','pending','pending','pending','pending']);
    assert.equal(seen.steps[0].credit?.kind,'task');
    assert.equal(seen.execution,undefined);
    assert.equal(calls.length,3);
    assert.equal(researchPlansDb.pending().length,0);
    assert.equal(researchPlansDb.read(2,free),null);
  } finally {
    server.close();
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
