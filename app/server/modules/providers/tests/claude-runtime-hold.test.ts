import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  abortClaudeSDKSession,
  listClaudeSDKBackgroundWork,
  listClaudeSDKSessionCrons,
  queryClaudeSDK,
  stopClaudeSDKTask,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * The runtime keeps the CLI's stdin open after a turn's `result` while the
 * turn's background work is outstanding, and lets go when that work has
 * reported. These drive `queryClaudeSDK` with a scripted SDK stream — the
 * seam is `context.createQuery` — and watch the held prompt stream: the CLI
 * exits when it ends, so "released" is the whole outcome.
 */

// A retired process is closed after this grace; short, so the tests see it.
process.env.CLAUDE_RETIRE_GRACE_MS = '60';

// The runtime's timers are unref'd so they never keep a process alive; in the
// server the HTTP listener does. Here nothing else would, and on Linux the test
// process ended in the middle of a stop that was waiting on one of them.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

const SESSION_ID = 'app-hold-session';
const NATIVE_ID = 'native-hold-session';

type Scripted = {
  emit: (message: Record<string, unknown>) => void;
  end: () => void;
  released: () => boolean;
  closed: () => boolean;
  /** Whether the runtime has started this CLI (called createQuery) yet. */
  created: () => boolean;
  stopped: string[];
};

/** How a scripted CLI misbehaves: never answering an interrupt, or living on after close. */
type Behaviour = { interruptNeverAnswers?: boolean; ignoresClose?: boolean };

/** A stand-in for the SDK query: yields what the test emits, and reads the held prompt to notice its release. */
function createScriptedQuery(
  behaviour: Behaviour = {},
): { createQuery: NonNullable<ProviderRuntimeContext['createQuery']>; script: Scripted } {
  const queue: Array<Record<string, unknown> | null> = [];
  let wake: (() => void) | null = null;
  let released = false;
  let closed = false;
  let created = false;
  const stopped: string[] = [];

  const script: Scripted = {
    emit: (message) => { queue.push(message); wake?.(); },
    end: () => { queue.push(null); wake?.(); },
    released: () => released,
    closed: () => closed,
    created: () => created,
    stopped,
  };

  const createQuery: NonNullable<ProviderRuntimeContext['createQuery']> = ({ prompt }) => {
    created = true;
    void (async () => {
      for await (const _message of prompt) { /* the CLI reads its stdin */ }
      released = true;
    })();

    const iterator = (async function* () {
      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = null;
          continue;
        }
        const next = queue.shift();
        if (next === null || next === undefined) {
          return;
        }
        yield next;
      }
    })();

    return Object.assign(iterator, {
      interrupt: () => (behaviour.interruptNeverAnswers ? new Promise<void>(() => {}) : Promise.resolve()),
      stopTask: async (taskId: string) => { stopped.push(taskId); },
      // Like the SDK: the process is gone and the stream ends — unless this
      // CLI is one that lives on regardless.
      close: () => {
        closed = true;
        if (!behaviour.ignoresClose) {
          queue.push(null);
          wake?.();
        }
      },
    });
  };

  return { createQuery, script };
}

async function withRun(
  runTest: (context: { script: Scripted; sent: NormalizedMessage[]; done: Promise<unknown> }) => Promise<void>,
): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
  const { createQuery, script } = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery,
  };

  try {
    const done = queryClaudeSDK('hello', { sessionId: SESSION_ID, cwd }, writer as never, context);
    await runTest({ script, sent, done });
    script.end();
    await done;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 25); });

// A fixed settle can be too short on a loaded machine; the supersede tests
// wait for the run to have actually processed its turn instead.
async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await settle();
  }
  assert.ok(condition(), 'condition never became true');
}

const init = () => ({ type: 'system', subtype: 'init', session_id: NATIVE_ID });
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
});
const ack = (id: string, text: string, toolUseResult: Record<string, unknown>) => ({
  type: 'user', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  tool_use_result: toolUseResult,
});
const taskStarted = (taskId: string, toolUseId: string, taskType: string) => ({
  type: 'system', subtype: 'task_started', session_id: NATIVE_ID, task_id: taskId, tool_use_id: toolUseId, description: `Task ${taskId}`, task_type: taskType,
});
const taskNotification = (taskId: string, toolUseId: string, status: string) => ({
  type: 'system', subtype: 'task_notification', session_id: NATIVE_ID, task_id: taskId, tool_use_id: toolUseId, status, summary: `Task ${taskId} ${status}`, output_file: '',
});
const result = () => ({ type: 'result', subtype: 'success', session_id: NATIVE_ID, result: 'launched', duration_ms: 1, num_turns: 1 });

test('stopping the last outstanding task releases the held process', async () => {
  await withRun(async ({ script, sent, done }) => {
    script.emit(init());
    script.emit(toolUse('toolu_wf', 'Workflow', { script: 'export const meta = {}' }));
    script.emit(taskStarted('wf1', 'toolu_wf', 'local_workflow'));
    script.emit(ack('toolu_wf', 'Workflow launched in background. Task ID: wf1', { status: 'async_launched', taskId: 'wf1', taskType: 'local_workflow' }));
    script.emit(result());
    await waitFor(() => sent.some(message => message.kind === 'complete'));

    // The turn is over for the client, the process is held for the workflow.
    assert.ok(sent.some((message) => message.kind === 'complete'));
    assert.deepEqual(listClaudeSDKBackgroundWork().map((entry) => [entry.sessionId, entry.tasks.map((task) => task.taskId)]), [[SESSION_ID, ['wf1']]]);
    assert.equal(script.released(), false, 'stdin stays open while the workflow runs');

    // The user stops it. The CLI answers with a `stopped` notification and
    // pushes no follow-up turn, so nothing else would ever end the hold.
    assert.equal(await stopClaudeSDKTask(SESSION_ID, 'wf1'), true);
    assert.deepEqual(script.stopped, ['wf1']);
    script.emit(taskNotification('wf1', 'toolu_wf', 'stopped'));
    await waitFor(script.released);

    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
    assert.equal(script.released(), true, 'the process is let go once nothing is outstanding');
    void done;
  });
});

test('a task that reported completed keeps the hold for the turn that relays its result', async () => {
  await withRun(async ({ script }) => {
    script.emit(init());
    script.emit(toolUse('toolu_wf', 'Workflow', { script: 'export const meta = {}' }));
    script.emit(taskStarted('wf1', 'toolu_wf', 'local_workflow'));
    script.emit(ack('toolu_wf', 'Workflow launched in background. Task ID: wf1', { status: 'async_launched', taskId: 'wf1', taskType: 'local_workflow' }));
    script.emit(result());
    await settle();

    // Completed, unlike stopped, is followed by a turn the CLI pushes to relay
    // the result; closing stdin at the notification would cut it short.
    script.emit(taskNotification('wf1', 'toolu_wf', 'completed'));
    await settle();
    assert.equal(script.released(), false);

    script.emit(result());
    await settle();
    assert.equal(script.released(), true, 'the follow-up turn\'s result ends the hold');
  });
});

test('the turn a held process starts on its own is announced and ends with its own complete', async () => {
  await withRun(async ({ script, sent }) => {
    const kinds = () => sent.map((message) => message.kind).filter((kind) => kind === 'complete' || kind === 'turn_resumed');
    script.emit(init());
    script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'look around', subagent_type: 'Explore', run_in_background: true }));
    script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    script.emit(ack('toolu_agent', 'Async agent launched successfully.', { status: 'async_launched', agentId: 'a1' }));
    script.emit(result());
    await waitFor(() => kinds().length === 1);
    assert.deepEqual(kinds(), ['complete']);

    // The agent's own output is background work, not a new turn.
    script.emit({
      type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: 'toolu_agent',
      message: { role: 'assistant', content: [{ type: 'text', text: 'searching' }] },
    });
    script.emit(taskNotification('a1', 'toolu_agent', 'completed'));
    await waitFor(() => sent.some((message) => message.kind === 'task_status'));
    await settle();
    assert.deepEqual(kinds(), ['complete']);

    // The CLI relays the result in a turn of its own: running again, once.
    script.emit({ type: 'stream_event', session_id: NATIVE_ID, parent_tool_use_id: null, event: { type: 'message_start' } });
    script.emit({
      type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text: 'The agent found it.' }] },
    });
    await waitFor(() => sent.some((message) => message.kind === 'text' && message.content === 'The agent found it.'));
    assert.deepEqual(kinds(), ['complete', 'turn_resumed']);
    const resumedAt = sent.findIndex((message) => message.kind === 'turn_resumed');
    const replyAt = sent.findIndex((message) => message.kind === 'text' && message.content === 'The agent found it.');
    assert.ok(resumedAt >= 0 && resumedAt < replyAt, 'announced before the reply streams');

    script.emit(result());
    await waitFor(() => kinds().length === 3 && script.released());
    assert.deepEqual(kinds(), ['complete', 'turn_resumed', 'complete']);
  });
});

test('an agent that ran in the foreground and settled before the result does not hold the process', async () => {
  await withRun(async ({ script }) => {
    // An Agent call without `run_in_background` is scored as background by
    // the static rule, but the CLI ran it in the foreground: its task started
    // and settled before the turn ended. The task events know that.
    script.emit(init());
    script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'Return the word FOUR', subagent_type: 'general-purpose' }));
    script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    script.emit(taskNotification('a1', 'toolu_agent', 'completed'));
    script.emit(ack('toolu_agent', 'FOUR', { status: 'completed', agentId: 'a1' }));
    script.emit(result());
    await waitFor(script.released);

    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
    assert.equal(script.released(), true, 'nothing is outstanding, so nothing to hold for');
  });
});

test('a new turn stops the tasks the held process still has going before letting it go', async () => {
  // Two runs on one session, each with its own scripted CLI: the first is
  // held for a background agent, the second is the user's next message.
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
  const first = createScriptedQuery();
  const second = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: Omit<ProviderRuntimeContext, 'createQuery'> = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  };

  try {
    const firstRun = queryClaudeSDK('start an agent', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: first.createQuery });
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'sleep 90', subagent_type: 'general-purpose', run_in_background: true }));
    first.script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    first.script.emit(ack('toolu_agent', 'Async agent launched successfully.', { status: 'async_launched', agentId: 'a1' }));
    first.script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(first.script.released(), false, 'the first process is held for its agent');

    // Closing stdin alone would leave the CLI waiting for the agent, so the
    // superseded process would live on next to the new one for as long as
    // the agent runs. The stop has to reach it before stdin ends, because the
    // SDK drops control requests written to an ended stdin.
    const secondRun = queryClaudeSDK('Continue', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: second.createQuery });
    await settle();
    assert.deepEqual(first.script.stopped, ['a1'], 'the held process is told to stop its agent');
    assert.equal(first.script.released(), true, 'and is then let go');
    assert.deepEqual(second.script.stopped, [], 'the new process is untouched');

    first.script.emit(taskNotification('a1', 'toolu_agent', 'stopped'));
    first.script.end();
    await firstRun;
    second.script.emit(init());
    second.script.emit(result());
    second.script.end();
    await secondRun;
    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a held process is still let go when stopping its tasks throws', async () => {
  // Stopping is best effort; a stop that throws on the spot must not keep the
  // held process alive or take the new turn down with it.
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
  const first = createScriptedQuery();
  const second = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: Omit<ProviderRuntimeContext, 'createQuery'> = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  };
  const throwingStop: NonNullable<ProviderRuntimeContext['createQuery']> = (options) =>
    Object.assign(first.createQuery(options), {
      stopTask: () => { throw new Error('stop failed'); },
    });

  try {
    const firstRun = queryClaudeSDK('start an agent', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: throwingStop });
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'sleep 90', subagent_type: 'general-purpose', run_in_background: true }));
    first.script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    first.script.emit(ack('toolu_agent', 'Async agent launched successfully.', { status: 'async_launched', agentId: 'a1' }));
    first.script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(first.script.released(), false, 'the first process is held for its agent');

    const secondRun = queryClaudeSDK('Continue', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: second.createQuery });
    await settle();
    assert.equal(first.script.released(), true, 'the held process is let go anyway');

    first.script.end();
    await firstRun;
    second.script.emit(init());
    second.script.emit(result());
    second.script.end();
    await secondRun;
    assert.equal(second.script.released(), true, 'the new turn ran to completion');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a turn whose tool emits no task events still holds on the static rule', async () => {
  await withRun(async ({ script }) => {
    script.emit(init());
    script.emit(toolUse('toolu_monitor', 'Monitor', { command: 'tail -f x', description: 'watch', timeout_ms: 1000 }));
    script.emit(ack('toolu_monitor', 'Monitor started', {}));
    script.emit(result());
    await settle();

    assert.equal(script.released(), false, 'Monitor reports no task, so the launch rule decides');
  });
});

/** Two runs on one session, each with its own scripted CLI, sharing one client writer. */
async function withTwoRuns(
  sessionId: string,
  runTest: (context: {
    first: ReturnType<typeof createScriptedQuery>;
    second: ReturnType<typeof createScriptedQuery>;
    sent: NormalizedMessage[];
    start: (which: 'first' | 'second', prompt: string) => Promise<unknown>;
  }) => Promise<void>,
  firstBehaviour: Behaviour = {},
): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
  const first = createScriptedQuery(firstBehaviour);
  const second = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: Omit<ProviderRuntimeContext, 'createQuery'> = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, id) => sessions.normalizeMessage(raw, id),
    isProviderInstalled: async () => true,
  };
  const start = (which: 'first' | 'second', prompt: string) => queryClaudeSDK(prompt, { sessionId, cwd }, writer as never,
    { ...context, createQuery: (which === 'first' ? first : second).createQuery });
  try {
    await runTest({ first, second, sent, start });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const say = (id: string, text: string) => ({
  type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { id, role: 'assistant', model: 'claude-test', content: [{ type: 'text', text }] },
});
const mentions = (sent: NormalizedMessage[], text: string) => sent.some((message) => JSON.stringify(message).includes(text));

test('a process replaced while held for a Monitor is ended, and nothing it says reaches the chat', async () => {
  // Monitor reports no task, so there is nothing to stop by id: before the
  // fix the old CLI lived on, answered its own late turns into the chat and
  // wrote them to the same session file as its replacement.
  await withTwoRuns('app-hold-monitor', async ({ first, second, sent, start }) => {
    const firstRun = start('first', 'watch the build');
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_monitor', 'Monitor', { command: 'tail -f build.log', description: 'watch' }));
    first.script.emit(ack('toolu_monitor', 'Monitor started', {}));
    first.script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(first.script.released(), false, 'held for the Monitor');

    const secondRun = start('second', 'next question');
    await settle();
    assert.equal(first.script.released(), true, 'the old process is let go');

    // A Monitor event wakes the old process into a turn of its own.
    first.script.emit(say('late', 'OLD PROCESS LATE REPLY'));
    await waitFor(() => first.script.closed());
    await firstRun;
    assert.equal(mentions(sent, 'OLD PROCESS LATE REPLY'), false, 'the replaced process is not heard');

    second.script.emit(init());
    second.script.emit(say('new', 'NEW PROCESS REPLY'));
    second.script.emit(result());
    await waitFor(() => mentions(sent, 'NEW PROCESS REPLY'));
    second.script.end();
    await secondRun;
    assert.equal(second.script.closed(), false, 'the new process is untouched');
  });
});

test('stopping a turn also stops its background agent and ends the process', async () => {
  await withTwoRuns('app-hold-abort', async ({ first, start }) => {
    const firstRun = start('first', 'start an agent');
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'long job', subagent_type: 'general-purpose', run_in_background: true }));
    first.script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    await settle();

    assert.equal(await abortClaudeSDKSession('app-hold-abort'), true);
    assert.deepEqual(first.script.stopped, ['a1'], 'interrupt() alone leaves the agent running');
    await waitFor(() => first.script.released());
    await waitFor(() => first.script.closed());
    await firstRun;
    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
  });
});

test('a stop returns only once the stopped process is gone, and the next turn still reports complete', async () => {
  // A stopped process that went on running next to the turn that replaced it
  // kept working and writing the same session: the new turn then resumed one
  // branch of the transcript and took the old one's work for another
  // conversation's. So the stop now waits for the process to exit. (The stop
  // flag is keyed by process, so the stopped one cannot swallow the next
  // turn's `complete` either.)
  await withTwoRuns('app-hold-abort-next', async ({ first, second, sent, start }) => {
    const firstRun = start('first', 'start an agent');
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'long job', subagent_type: 'general-purpose', run_in_background: true }));
    first.script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    await settle();
    assert.equal(await abortClaudeSDKSession('app-hold-abort-next'), true);
    assert.equal(first.script.closed(), true, 'the stopped process is gone when the stop returns');
    await firstRun;

    const completesBefore = sent.filter((message) => message.kind === 'complete').length;
    const secondRun = start('second', 'next question');
    await settle();
    second.script.emit(init());
    second.script.emit(result());
    await waitFor(() => sent.filter((message) => message.kind === 'complete').length > completesBefore);

    second.script.end();
    await secondRun;
  });
});

test('a stop the CLI never answers still ends the process', async () => {
  // The CLI drops an interrupt written after its stdin has ended, and one busy
  // waking itself for background work may not answer for a long time. The
  // stop used to wait on the answer and, if it failed, leave the process
  // running.
  const previous = process.env.CLAUDE_INTERRUPT_TIMEOUT_MS;
  process.env.CLAUDE_INTERRUPT_TIMEOUT_MS = '80';
  try {
    await withTwoRuns('app-hold-abort-unanswered', async ({ first, start }) => {
      const firstRun = start('first', 'long job');
      await settle();
      first.script.emit(init());
      await settle();
      assert.equal(await abortClaudeSDKSession('app-hold-abort-unanswered'), true);
      assert.equal(first.script.closed(), true);
      await firstRun;
    }, { interruptNeverAnswers: true });
  } finally {
    process.env.CLAUDE_INTERRUPT_TIMEOUT_MS = previous;
  }
});

test('a stop reports failure when the process will not end', async () => {
  const previous = process.env.CLAUDE_PROCESS_EXIT_WAIT_MS;
  process.env.CLAUDE_PROCESS_EXIT_WAIT_MS = '80';
  try {
    await withTwoRuns('app-hold-abort-stuck', async ({ first, start }) => {
      const firstRun = start('first', 'long job');
      await settle();
      first.script.emit(init());
      await settle();
      assert.equal(await abortClaudeSDKSession('app-hold-abort-stuck'), false, 'the caller must not start another turn');
      first.script.end();
      await firstRun;
    }, { ignoresClose: true });
  } finally {
    process.env.CLAUDE_PROCESS_EXIT_WAIT_MS = previous;
  }
});

test('a new turn starts its process only after the held one it replaces has exited', async () => {
  await withTwoRuns('app-hold-replace-order', async ({ first, second, sent, start }) => {
    const firstRun = start('first', 'watch the build');
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_monitor', 'Monitor', { command: 'tail -f build.log', description: 'watch' }));
    first.script.emit(ack('toolu_monitor', 'Monitor started', {}));
    first.script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));

    const secondRun = start('second', 'next question');
    await settle();
    // The held process is let go at once, but closed only after its grace.
    assert.equal(first.script.released(), true);
    assert.equal(first.script.closed(), false);
    assert.equal(second.script.created(), false, 'no second process while the first one lives');

    await waitFor(() => second.script.created());
    assert.equal(first.script.closed(), true, 'the first was gone before the second started');
    await firstRun;
    second.script.end();
    await secondRun;
  });
});

test('a real CLI process that outlives its close is killed, and the stop waits for it', async () => {
  // The runtime spawns the CLI itself (the SDK's spawnClaudeCodeProcess seam),
  // so it can see the process exit and kill one that will not. This child
  // ignores the end of its stdin, like a CLI waiting on background agents.
  const previous = process.env.CLAUDE_PROCESS_EXIT_WAIT_MS;
  process.env.CLAUDE_PROCESS_EXIT_WAIT_MS = '150';
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
  let child: { exitCode: number | null; killed: boolean; kill: (signal: NodeJS.Signals) => boolean } | null = null;
  try {
    const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
    const context: ProviderRuntimeContext = {
      resolveProviderSessionId: () => null,
      resolveResumeModel: async () => undefined,
      getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
      normalizeMessage: (raw, id) => sessions.normalizeMessage(raw, id),
      isProviderInstalled: async () => true,
      createQuery: ({ prompt, options }) => {
        void (async () => { for await (const _message of prompt) { /* stdin */ } })();
        const spawned = options.spawnClaudeCodeProcess({
          command: process.execPath,
          args: ['-e', 'process.stdin.resume(); setInterval(() => {}, 1000);'],
          env: process.env,
        });
        child = spawned;
        const exited = new Promise<void>((resolve) => { spawned.once('exit', () => resolve()); });
        const iterator = (async function* () {
          yield init();
          await exited;
        })();
        return Object.assign(iterator, {
          interrupt: async () => {},
          // Like the SDK's close before its own kill fires: only stdin ends.
          close: () => { spawned.stdin.end(); },
        });
      },
    };
    const writer = { send: () => {}, userId: null };
    const run = queryClaudeSDK('long job', { sessionId: 'app-hold-real-child', cwd }, writer as never, context);
    await waitFor(() => child !== null);
    await settle();

    assert.equal(await abortClaudeSDKSession('app-hold-real-child'), true);
    const ended = child as unknown as { exitCode: number | null; killed: boolean };
    assert.ok(ended.killed || ended.exitCode !== null, 'the process is gone when the stop returns');
    await run;
  } finally {
    // Never leave the test's own child running, whatever happened above.
    (child as { kill: (signal: NodeJS.Signals) => boolean } | null)?.kill('SIGKILL');
    process.env.CLAUDE_PROCESS_EXIT_WAIT_MS = previous;
    await rm(cwd, { recursive: true, force: true });
  }
});

/**
 * A cron job the session scheduled fires only while its CLI is up, so the
 * process stays held through each firing turn and is let go once the job is
 * gone. The Stop hook's `session_crons` is what the runtime trusts for the
 * list; the scripted stream cannot run hooks, so the test calls it.
 */
test('a session with a cron job stays held through its firings until the job is deleted', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-cron-'));
  const { createQuery, script } = createScriptedQuery();
  let stopHook: ((input: Record<string, unknown>) => Promise<unknown>) | null = null;
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery: (args) => {
      const hooks = (args.options as { hooks?: Record<string, Array<{ hooks: Array<typeof stopHook> }>> }).hooks;
      stopHook = hooks?.Stop?.[0]?.hooks?.[0] ?? null;
      return createQuery(args);
    },
  };
  const sessionId = 'app-cron-session';
  const job = { id: 'c1', schedule: '*/10 * * * *', recurring: true, prompt: 'Check CI' };
  const cronEvents = () => sent.filter((message) => message.kind === 'session_crons');
  const completes = () => sent.filter((message) => message.kind === 'complete').length;

  try {
    const done = queryClaudeSDK('watch CI', { sessionId, cwd }, writer as never, context);
    await waitFor(script.created);
    script.emit(init());
    script.emit(toolUse('toolu_cron', 'CronCreate', { cron: job.schedule, prompt: job.prompt }));
    script.emit(ack('toolu_cron', 'Scheduled recurring job c1', { id: 'c1', humanSchedule: 'Every 10 minutes', recurring: true, nextFireAt: Date.now() + 600_000 }));
    await waitFor(() => cronEvents().length === 1);
    assert.deepEqual(listClaudeSDKSessionCrons(sessionId).map((cron) => [cron.id, cron.humanSchedule]), [['c1', 'Every 10 minutes']]);
    await stopHook!({ hook_event_name: 'Stop', session_crons: [job] });
    script.emit(result());
    await waitFor(() => completes() === 1);
    assert.equal(script.released(), false, 'held so the job can fire');

    // The job fires: a turn of its own, which used to end the hold.
    script.emit({ type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'CI is green' }] } });
    await stopHook!({ hook_event_name: 'Stop', session_crons: [job] });
    script.emit(result());
    await settle();
    assert.equal(script.released(), false, 'still held after a firing while the job remains');

    // Deleted: the list empties and the process is let go at the turn's end.
    script.emit(toolUse('toolu_del', 'CronDelete', { id: 'c1' }));
    script.emit(ack('toolu_del', 'Cancelled job c1.', { id: 'c1' }));
    await waitFor(() => listClaudeSDKSessionCrons(sessionId).length === 0);
    await stopHook!({ hook_event_name: 'Stop', session_crons: [] });
    script.emit(result());
    await waitFor(script.released);
    assert.deepEqual((cronEvents().at(-1) as { crons?: unknown } | undefined)?.crons, []);

    script.end();
    await done;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a session\'s jobs are kept as dormant when its process ends', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-cron-'));
  const { createQuery, script } = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery,
  };
  const sessionId = 'app-cron-dormant-session';
  try {
    const done = queryClaudeSDK('remind me', { sessionId, cwd }, writer as never, context);
    await waitFor(script.created);
    script.emit(init());
    script.emit(toolUse('toolu_cron', 'CronCreate', { cron: '7 * * * *', prompt: 'Hourly check' }));
    script.emit(ack('toolu_cron', 'Scheduled recurring job h1', { id: 'h1', recurring: true }));
    script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(listClaudeSDKSessionCrons(sessionId)[0]?.dormant, undefined);

    // The process goes away (here: the stream ends); the CLI restores the job on resume.
    script.end();
    await done;
    const [job] = listClaudeSDKSessionCrons(sessionId);
    assert.equal(job?.id, 'h1');
    assert.equal(job?.dormant, true);
    const last = sent.filter((message) => message.kind === 'session_crons').at(-1) as { crons?: Array<{ dormant?: boolean }> } | undefined;
    assert.equal(last?.crons?.[0]?.dormant, true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a killed task_updated patch releases the held process when no task remains', async () => {
  await withRun(async ({ script, sent }) => {
    script.emit(init());
    script.emit(toolUse('toolu_bash', 'Bash', { command: 'sleep 3900', run_in_background: true }));
    script.emit(taskStarted('b_sleep', 'toolu_bash', 'local_bash'));
    script.emit(ack('toolu_bash', 'Running in background', { backgroundTaskId: 'b_sleep' }));
    script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(script.released(), false);

    assert.equal(await stopClaudeSDKTask(SESSION_ID, 'b_sleep'), true);
    // CLI reports only a `task_updated` patch with `status: 'killed'` and no `task_notification`.
    script.emit({ type: 'system', subtype: 'task_updated', session_id: NATIVE_ID, task_id: 'b_sleep', patch: { status: 'killed' } });
    await waitFor(script.released);

    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
    assert.equal(script.released(), true);
  });
});

test('stopClaudeSDKTask retires a held process when stopTask never emits a terminal event', async () => {
  const prevSettle = process.env.CLAUDE_STOP_TASK_SETTLE_MS;
  process.env.CLAUDE_STOP_TASK_SETTLE_MS = '60';
  try {
    await withRun(async ({ script, sent }) => {
      script.emit(init());
      script.emit(toolUse('toolu_bash', 'Bash', { command: 'sleep 3900', run_in_background: true }));
      script.emit(taskStarted('b_stuck', 'toolu_bash', 'local_bash'));
      script.emit(ack('toolu_bash', 'Running in background', { backgroundTaskId: 'b_stuck' }));
      script.emit(result());
      await waitFor(() => sent.some((message) => message.kind === 'complete'));

      // stopTask resolves silently, and the CLI never sends task_notification or task_updated.
      assert.equal(await stopClaudeSDKTask(SESSION_ID, 'b_stuck'), true);
      await waitFor(() => script.closed() && listClaudeSDKBackgroundWork().length === 0);

      const stoppedNotice = sent.find(
        (message) => message.kind === 'task_status' && message.taskId === 'b_stuck' && message.status === 'stopped',
      );
      assert.ok(stoppedNotice, 'clients receive a synthetic stopped task_status event');
      assert.equal(stoppedNotice?.toolUseId, 'toolu_bash');
      assert.equal(script.released(), true);
    });
  } finally {
    if (prevSettle === undefined) delete process.env.CLAUDE_STOP_TASK_SETTLE_MS;
    else process.env.CLAUDE_STOP_TASK_SETTLE_MS = prevSettle;
  }
});

test('stopClaudeSDKTask falls back cleanly when stopTask rejects or times out without killing sibling tasks', async () => {
  const prevTimeout = process.env.CLAUDE_STOP_TASK_TIMEOUT_MS;
  const prevSettle = process.env.CLAUDE_STOP_TASK_SETTLE_MS;
  process.env.CLAUDE_STOP_TASK_TIMEOUT_MS = '60';
  process.env.CLAUDE_STOP_TASK_SETTLE_MS = '60';
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-stop-fallback-'));
  const { createQuery, script } = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const failingStop: NonNullable<ProviderRuntimeContext['createQuery']> = (options) =>
    Object.assign(createQuery(options), {
      stopTask: async (taskId: string) => {
        if (taskId === 'b_fail') throw new Error('CLI rejected stop_task');
        // Hang forever for b_hang to exercise the timeout path.
        await new Promise<void>(() => {});
      },
    });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery: failingStop,
  };
  const sessionId = 'app-stop-fallback-session';
  try {
    const done = queryClaudeSDK('start two commands', { sessionId, cwd }, writer as never, context);
    await waitFor(script.created);
    script.emit(init());
    script.emit(toolUse('toolu_b1', 'Bash', { command: 'sleep 100', run_in_background: true }));
    script.emit(taskStarted('b_fail', 'toolu_b1', 'local_bash'));
    script.emit(toolUse('toolu_b2', 'Bash', { command: 'sleep 200', run_in_background: true }));
    script.emit(taskStarted('b_hang', 'toolu_b2', 'local_bash'));
    script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));

    // Failing stopTask on one of two tasks settles only that task and keeps the sibling alive.
    assert.equal(await stopClaudeSDKTask(sessionId, 'b_fail'), true);
    assert.equal(script.released(), false, 'sibling task still holds the process');
    assert.deepEqual(
      listClaudeSDKBackgroundWork().find((entry) => entry.sessionId === sessionId)?.tasks.map((task) => task.taskId),
      ['b_hang'],
    );

    // Timing out on the last remaining task retires the held process cleanly.
    assert.equal(await stopClaudeSDKTask(sessionId, 'b_hang'), true);
    await waitFor(() => script.closed());
    assert.deepEqual(listClaudeSDKBackgroundWork().filter((entry) => entry.sessionId === sessionId), []);
    script.end();
    await done;
  } finally {
    if (prevTimeout === undefined) delete process.env.CLAUDE_STOP_TASK_TIMEOUT_MS;
    else process.env.CLAUDE_STOP_TASK_TIMEOUT_MS = prevTimeout;
    if (prevSettle === undefined) delete process.env.CLAUDE_STOP_TASK_SETTLE_MS;
    else process.env.CLAUDE_STOP_TASK_SETTLE_MS = prevSettle;
    await rm(cwd, { recursive: true, force: true });
  }
});

test('rapid concurrent stopClaudeSDKTask calls coalesce onto a single SDK stopTask request', async () => {
  const prevTimeout = process.env.CLAUDE_STOP_TASK_TIMEOUT_MS;
  process.env.CLAUDE_STOP_TASK_TIMEOUT_MS = '200';
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-stop-dedupe-'));
  const { createQuery, script } = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  let stopCalls = 0;
  let resolveStop: () => void = () => {};
  const slowStop: NonNullable<ProviderRuntimeContext['createQuery']> = (options) =>
    Object.assign(createQuery(options), {
      stopTask: async () => {
        stopCalls += 1;
        await new Promise<void>((resolve) => { resolveStop = resolve; });
      },
    });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery: slowStop,
  };
  const sessionId = 'app-stop-dedupe-session';
  try {
    const done = queryClaudeSDK('start command', { sessionId, cwd }, writer as never, context);
    await waitFor(script.created);
    script.emit(init());
    script.emit(toolUse('toolu_b1', 'Bash', { command: 'sleep 100', run_in_background: true }));
    script.emit(taskStarted('b_dup', 'toolu_b1', 'local_bash'));
    script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));

    const p1 = stopClaudeSDKTask(sessionId, 'b_dup');
    const p2 = stopClaudeSDKTask(sessionId, 'b_dup');
    const p3 = stopClaudeSDKTask(sessionId, 'b_dup');
    await settle();
    assert.equal(stopCalls, 1, 'repeated clicks while stopping only issue one SDK stop_task request');

    resolveStop();
    script.emit(taskNotification('b_dup', 'toolu_b1', 'stopped'));
    assert.deepEqual(await Promise.all([p1, p2, p3]), [true, true, true]);
    await waitFor(script.released);
    script.end();
    await done;
  } finally {
    if (prevTimeout === undefined) delete process.env.CLAUDE_STOP_TASK_TIMEOUT_MS;
    else process.env.CLAUDE_STOP_TASK_TIMEOUT_MS = prevTimeout;
    await rm(cwd, { recursive: true, force: true });
  }
});
