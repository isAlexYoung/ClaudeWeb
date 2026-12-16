import assert from 'node:assert/strict';
import test from 'node:test';

import { createSessionCronTracker, nextCronMatch } from '@/modules/providers/list/claude/claude-session-crons.js';

// Message shapes as the SDK streams them (verified against CLI 2.1.335).
const call = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const result = (id: string, toolUseResult: Record<string, unknown>, isError = false) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...(isError ? { is_error: true } : {}) }] },
  tool_use_result: toolUseResult,
});

const at = (text: string) => new Date(text).getTime();

test('nextCronMatch steps, ranges and pinned dates in local time', () => {
  assert.equal(nextCronMatch('*/10 * * * *', at('2026-12-03T19:51:30')), at('2026-12-03T20:00:00'));
  assert.equal(nextCronMatch('3-59/10 * * * *', at('2026-12-03T19:44:00')), at('2026-12-03T19:53:00'));
  assert.equal(nextCronMatch('57 8 * * 1-5', at('2026-12-04T09:00:00')), at('2026-12-07T08:57:00'));
  assert.equal(nextCronMatch('30 14 28 2 *', at('2026-12-03T00:00:00')), at('2027-02-28T14:30:00'));
  // Never the minute it is asked in: that one has already started.
  assert.equal(nextCronMatch('* * * * *', at('2026-12-03T10:00:00')), at('2026-12-03T10:01:00'));
  assert.equal(nextCronMatch('not a cron', Date.now()), undefined);
  assert.equal(nextCronMatch('61 * * * *', Date.now()), undefined);
});

test('a CronCreate result lists the job with the CLI wording and fire time', () => {
  let now = at('2026-12-03T19:48:50');
  const tracker = createSessionCronTracker(() => now);
  tracker.apply('s1', call('t1', 'CronCreate', { cron: '3-59/10 * * * *', prompt: 'Check CI', recurring: true }));
  const changed = tracker.apply('s1', result('t1', {
    id: '0e598f1d', humanSchedule: '3-59/10 * * * *', recurring: true, durable: false,
    nextFireAt: at('2026-12-03T19:53:00') + 4_000,
  }));
  assert.equal(changed, true);
  const [cron] = tracker.list('s1');
  assert.equal(cron.id, '0e598f1d');
  assert.equal(cron.prompt, 'Check CI');
  assert.equal(cron.kind, 'cron');
  assert.equal(cron.nextFireAt, at('2026-12-03T19:53:00') + 4_000);
  assert.equal(tracker.has('s1'), true);

  // After it fires, the next run keeps the CLI's per-job delay.
  now = at('2026-12-03T19:55:00');
  assert.equal(tracker.list('s1')[0].nextFireAt, at('2026-12-03T20:03:00') + 4_000);
});

test('CronDelete removes the job; a failed call changes nothing', () => {
  const tracker = createSessionCronTracker();
  tracker.apply('s1', call('t1', 'CronCreate', { cron: '*/5 * * * *', prompt: 'x' }));
  tracker.apply('s1', result('t1', { id: 'abc', recurring: true }));
  tracker.apply('s1', call('t2', 'CronDelete', { id: 'abc' }));
  assert.equal(tracker.apply('s1', result('t2', {}, true)), false);
  assert.equal(tracker.has('s1'), true);
  tracker.apply('s1', call('t3', 'CronDelete', { id: 'abc' }));
  assert.equal(tracker.apply('s1', result('t3', { id: 'abc' })), true);
  assert.equal(tracker.has('s1'), false);
});

test('calls made inside a subagent are not the session\'s own', () => {
  const tracker = createSessionCronTracker();
  tracker.apply('s1', { ...call('t1', 'CronCreate', { cron: '* * * * *', prompt: 'x' }), parent_tool_use_id: 'agent' });
  assert.equal(tracker.apply('s1', result('t1', { id: 'abc' })), false);
  assert.equal(tracker.has('s1'), false);
});

test('the Stop hook list is the truth: drops fired jobs, adds restored ones', () => {
  const tracker = createSessionCronTracker();
  tracker.apply('s1', call('t1', 'CronCreate', { cron: '*/5 * * * *', prompt: 'keep' }));
  tracker.apply('s1', result('t1', { id: 'a', humanSchedule: 'Every 5 minutes', recurring: true }));
  tracker.apply('s1', call('t2', 'CronCreate', { cron: '0 9 4 12 *', prompt: 'once', recurring: false }));
  tracker.apply('s1', result('t2', { id: 'b', recurring: false }));

  const changed = tracker.reconcile('s1', [
    { id: 'a', schedule: '*/5 * * * *', recurring: true, prompt: 'keep' },
    { id: 'c', schedule: '7 * * * *', recurring: true, prompt: 'restored on resume' },
  ]);
  assert.equal(changed, true);
  const crons = tracker.list('s1');
  assert.deepEqual(crons.map((cron) => cron.id), ['a', 'c']);
  assert.equal(crons[0].humanSchedule, 'Every 5 minutes');
  assert.equal(crons[1].prompt, 'restored on resume');

  assert.equal(tracker.reconcile('s1', []), true);
  assert.equal(tracker.has('s1'), false);
  assert.equal(tracker.reconcile('s1', undefined), false);
});

test('a wake-up is listed at once and takes its id from the Stop hook', () => {
  const tracker = createSessionCronTracker();
  const scheduledFor = at('2026-12-03T20:08:00');
  tracker.apply('s1', call('t1', 'ScheduleWakeup', { delaySeconds: 60, reason: 'watch CI', prompt: 'Check the run' }));
  tracker.apply('s1', result('t1', { scheduledFor, clampedDelaySeconds: 60, wasClamped: false }));
  let [wakeup] = tracker.list('s1');
  assert.equal(wakeup.kind, 'wakeup');
  assert.equal(wakeup.reason, 'watch CI');
  assert.equal(wakeup.nextFireAt, scheduledFor);

  tracker.reconcile('s1', [{ id: '14be0d8d', schedule: '8 20 3 12 *', recurring: false, prompt: 'Check the run' }]);
  [wakeup] = tracker.list('s1');
  assert.equal(wakeup.id, '14be0d8d');
  assert.equal(wakeup.reason, 'watch CI');
  assert.equal(wakeup.nextFireAt, scheduledFor);
});

test('dormant jobs stay listed and are marked until the process is back', () => {
  const tracker = createSessionCronTracker();
  tracker.reconcile('s1', [{ id: 'a', schedule: '*/5 * * * *', recurring: true, prompt: 'x' }]);
  assert.equal(tracker.setDormant('s1', true), true);
  assert.equal(tracker.list('s1')[0].dormant, true);
  assert.equal(tracker.setDormant('s1', true), false);
  assert.equal(tracker.setDormant('s1', false), true);
  assert.equal(tracker.list('s1')[0].dormant, undefined);
  // A session with nothing scheduled has nothing to announce.
  assert.equal(tracker.setDormant('s2', true), false);
});

test('soonestFireAt reads across the session\'s jobs', () => {
  const now = at('2026-12-03T10:00:30');
  const tracker = createSessionCronTracker(() => now);
  tracker.reconcile('s1', [
    { id: 'a', schedule: '0 * * * *', recurring: true, prompt: 'hourly' },
    { id: 'b', schedule: '*/15 * * * *', recurring: true, prompt: 'quarterly' },
  ]);
  assert.equal(tracker.soonestFireAt('s1'), at('2026-12-03T10:15:00'));
  assert.equal(tracker.soonestFireAt('nobody'), undefined);
});

test('reconcile pairs a sole provisional wake-up with a sole new one-shot even when the prompt text differs', () => {
  const tracker = createSessionCronTracker();
  const scheduledFor = at('2026-12-03T20:08:00');
  tracker.apply('s1', call('t1', 'ScheduleWakeup', { delaySeconds: 60, reason: 'wait for build', prompt: 'Check build' }));
  tracker.apply('s1', result('t1', { scheduledFor, clampedDelaySeconds: 60, wasClamped: false }));

  tracker.reconcile('s1', [{ id: 'real99', schedule: '8 20 3 12 *', recurring: false, prompt: 'Check build (normalized)' }]);
  const [wakeup] = tracker.list('s1');
  assert.equal(wakeup.id, 'real99');
  assert.equal(wakeup.kind, 'wakeup');
  assert.equal(wakeup.reason, 'wait for build');
});

test('CronDelete of a real id drops an unreconciled sole provisional wake-up', () => {
  const tracker = createSessionCronTracker();
  const scheduledFor = at('2026-12-03T20:08:00');
  tracker.apply('s1', call('t1', 'ScheduleWakeup', { delaySeconds: 60, reason: 'wait for build', prompt: 'Check build' }));
  tracker.apply('s1', result('t1', { scheduledFor, clampedDelaySeconds: 60, wasClamped: false }));
  assert.equal(tracker.list('s1')[0]?.id, 'wakeup:t1');

  tracker.apply('s1', call('t2', 'CronDelete', { id: 'real99' }));
  assert.equal(tracker.apply('s1', result('t2', { id: 'real99' })), true);
  assert.equal(tracker.has('s1'), false);
});
