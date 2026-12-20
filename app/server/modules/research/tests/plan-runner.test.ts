import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, researchPlansDb as db } from '@/modules/database/index.js';
import { createPlanRunner } from '@/modules/research/services/plan-runner.service.js';
import { researchPlansService } from '@/modules/research/services/plans.service.js';
import type { NormalizedMessage } from '@/shared/types.js';

function events(content = 'Done') {
  return [
    { kind: 'tool_use', toolName: 'Write', toolInput: { file_path: 'notes.md' } },
    { kind: 'text', role: 'assistant', content },
    { kind: 'complete', exitCode: 0 },
  ] as NormalizedMessage[];
}

async function fixture(work: (f: ReturnType<typeof build>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'cw-runner-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'test.db');
  try {
    await writeFile(process.env.DATABASE_PATH, '');
    getConnection().exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2)');
    db.initialize();
    await writeFile(join(dir,'notes.md'),'Notes');
    await work(build(dir));
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

function build(dir: string) {
  const queue: (() => void)[] = [];
  const launches: Record<string, unknown>[] = [];
  const runtime = {
    busy: () => false,
    launch(_id: string, _owner: number, _content: string, options: Record<string, unknown>) {
      launches.push(options);
      return { turn: { events: events() }, done: Promise.resolve({ started: true, error: null }) };
    },
    stop: async () => true,
    root: () => dir,
    defer: (task: () => void) => queue.push(task),
  };
  const runner = createPlanRunner(runtime);
  function begin(sessionId = 's', background = true, content = 'Done', mode = 'continuous') {
    const seed = { steps: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }], settings: { background } };
    return runner.admit({
      owner: 1, sessionId, request: { revision: 0, stepId: 'a', zh: true, mode, seed },
      options: { attachments: ['private'], cwd: '/secret', model: 'demo', permissionMode: 'default', toolsSettings: { disallowedTools: ['WebFetch'] } },
      connected: () => false, run: { events: events(content) },
    });
  }
  async function drain() {
    while (queue.length) { queue.shift()!(); await Promise.resolve(); }
  }
  return { queue, launches, runtime, runner, begin, drain };
}

test('disconnected execution persists, restores only queued work and claims each successor once', () =>
  fixture(async ({ begin, runtime, launches, queue, drain }) => {
    const first = begin();
    assert.throws(() => begin(), /conflict/);
    first(null);
    first(null);
    assert.equal(db.read(1,'s')?.execution?.phase, 'queued');
    queue.length = 0;
    closeConnection();
    db.initialize();
    const restarted = createPlanRunner(runtime);
    restarted.recover();
    restarted.recover();
    await drain();
    const plan = db.read(1,'s')!;
    assert.deepEqual(plan.steps.map(step => [step.status, step.runCount]), [['completed',1],['completed',1],['completed',1]]);
    assert.deepEqual(plan.steps[0].outputs, ['notes.md']);
    assert.equal(launches.length, 2);
    assert.deepEqual(launches[0], { model: 'demo', permissionMode: 'default', toolsSettings: { disallowedTools: ['WebFetch'] } });
    assert.equal(plan.execution, undefined);
    assert.equal(db.pending().length, 0);
  }));

test('unknown interrupted turn pauses, stale device and late completion cannot claim or stop replacement', () =>
  fixture(async ({ begin, runtime, launches, drain }) => {
    const finish = begin();
    const old = db.read(1, 's')!;
    const restarted = createPlanRunner(runtime);
    restarted.recover();
    const plan = db.read(1, 's')!;
    assert.equal(plan.steps[0].status, 'paused');
    assert.match(plan.pausedReason!, /重启/);
    const retry = (revision: number) => restarted.admit({ sessionId: 's', owner: 1, options: {}, connected: () => true,
      request: { revision, stepId: 'a', mode: 'continuous', zh: true }, run: { events: events() } });
    assert.throws(() => retry(old.updatedAt), /conflict/);
    const end = retry(plan.updatedAt);
    assert.throws(() => retry(plan.updatedAt), /conflict/);
    finish(null);
    const id = db.read(1, 's')!.execution!.id;
    await assert.rejects(restarted.stop(1,'s',old.execution!.id), /conflict/);
    await assert.rejects(restarted.stop(2,'s',id), /conflict/);
    await restarted.stop(1,'s',id);
    end(null);
    await drain();
    assert.equal(db.read(1,'s')?.steps[0].status, 'paused');
    assert.equal(launches.length, 0);
  }));

test('single runs, foreground disconnect, quota, approval, stop and manual checkpoints never auto-advance', () =>
  fixture(async ({ begin, runner, launches, drain }) => {
    begin('single', true, 'Done', 'single')(null);
    begin('off', false)(null);
    begin('quota')('429');
    begin('input', true, '[NEEDS_INPUT] Which file?')(null);
    const disabled = begin('disable');
    researchPlansService.updateSettings(1, 'disable', { background: false });
    disabled(null);
    assert.equal(db.read(1,'disable')!.steps[1].status, 'pending');
    const finish = begin('check');
    researchPlansService.updateSettings(1, 'check', { pauseAfterEachStep: true });
    finish(null);
    begin('cancel')(null);
    await runner.stop(1, 'cancel', db.read(1,'cancel')!.execution!.id);
    await drain();
    assert.equal(launches.length, 0);
    assert.equal(db.read(1,'single')?.steps[0].status, 'completed');
    assert.equal(db.read(1,'check')?.steps[1].status, 'pending');
    for (const id of ['check','off','quota','input','cancel']) assert.ok(db.read(1,id)?.pausedReason);
  }));

test('a second device may enable continuation on the template turn or resume a paused plan once', () =>
  fixture(async ({ begin, runner, launches, drain }) => {
    const end = begin('enable', false, 'Done', 'single');
    researchPlansService.updateSettings(1,'enable', { background: true });
    end(null);
    await drain();
    assert.equal(launches.length, 2);
    begin('resume')(null);
    await runner.stop(1, 'resume', db.read(1,'resume')!.execution!.id);
    const revision = db.read(1,'resume')!.updatedAt;
    const resume = () => runner.admit({ owner: 1, sessionId: 'resume', options: {}, connected: () => false,
      run: { events: events() }, request: { revision, stepId: 'b', mode: 'continuous', zh: false } });
    const finish = resume();
    assert.throws(resume, /conflict/);
    finish(null);
    await drain();
    assert.equal(launches.length, 3);
    assert.ok(db.read(1,'resume')!.steps.every(s => s.status === 'completed'));
  }));
