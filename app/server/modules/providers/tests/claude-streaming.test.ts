import assert from 'node:assert/strict';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { createStreamDeltaBuffer } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { NormalizedMessage } from '@/shared/types.js';

// `stream_event` shapes as SDK 0.3.165 yields them with includePartialMessages.
const streamEvent = (delta: Record<string, unknown>, parent: string | null = null) => ({
  type: 'stream_event',
  parent_tool_use_id: parent,
  session_id: 'native',
  event: { type: 'content_block_delta', index: 0, delta },
});

const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });

test('streamed reply and thinking text normalize to stream_delta by block type', () => {
  const [text] = sessions.normalizeMessage(streamEvent({ type: 'text_delta', text: 'The answer' }), 's1');
  assert.equal(text.kind, 'stream_delta');
  assert.equal(text.blockType, 'text');
  assert.equal(text.content, 'The answer');

  const [thinking] = sessions.normalizeMessage(streamEvent({ type: 'thinking_delta', thinking: 'Weighing' }), 's1');
  assert.equal(thinking.kind, 'stream_delta');
  assert.equal(thinking.blockType, 'thinking');
  assert.equal(thinking.content, 'Weighing');
});

test('signatures, tool input, other events and subagent streams are not previewed', () => {
  assert.deepEqual(sessions.normalizeMessage(streamEvent({ type: 'signature_delta', signature: 'abc' }), 's1'), []);
  assert.deepEqual(sessions.normalizeMessage(streamEvent({ type: 'input_json_delta', partial_json: '{"a"' }), 's1'), []);
  assert.deepEqual(sessions.normalizeMessage(streamEvent({ type: 'text_delta', text: 'agent' }, 'toolu_agent'), 's1'), []);
  assert.deepEqual(sessions.normalizeMessage({ type: 'stream_event', event: { type: 'message_start' } }, 's1'), []);
  assert.deepEqual(sessions.normalizeMessage({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }, 's1'), []);
});

const delta = (blockType: 'text' | 'thinking', content: string) =>
  ({ id: content, sessionId: 's1', timestamp: '', provider: 'claude', kind: 'stream_delta', blockType, content }) as NormalizedMessage;

test('the delta buffer joins a block\'s deltas and sends them on flush', () => {
  const sent: NormalizedMessage[] = [];
  const buffer = createStreamDeltaBuffer((message) => sent.push(message), 10_000);
  buffer.push(delta('thinking', 'Weigh'));
  buffer.push(delta('thinking', 'ing'));
  assert.equal(sent.length, 0);
  // A new block type sends the previous block's text first, in order.
  buffer.push(delta('text', 'The '));
  buffer.push(delta('text', 'answer'));
  buffer.flush();
  assert.deepEqual(sent.map((message) => [message.blockType, message.content]), [['thinking', 'Weighing'], ['text', 'The answer']]);
  buffer.flush();
  assert.equal(sent.length, 2);
});

test('the delta buffer sends on its own after the flush interval', async () => {
  const sent: NormalizedMessage[] = [];
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const buffer = createStreamDeltaBuffer((message) => sent.push(message), 5);
    buffer.push(delta('text', 'Hi'));
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    assert.deepEqual(sent.map((message) => message.content), ['Hi']);
  } finally {
    clearInterval(keepAlive);
  }
});
