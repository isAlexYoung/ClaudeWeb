import assert from 'node:assert/strict';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { appendFilesInputTag } from '@/shared/image-attachments.js';

const SESSION_ID = 'session-1';

// ---------------------------------------------------------------- Claude

const scaleNote = '[Image: original 1600x2400, displayed at 1568x2352. Multiply coordinates by 1.02 to map to original image.]';

test('Claude image scale notes never become user bubbles during streaming or history replay', () => {
  const provider = new ClaudeSessionsProvider();
  const note = { type: 'text', text: scaleNote };
  for (const entry of [
    { isSynthetic: true, message: { role: 'user', content: [note] } },
    { message: { role: 'user', content: scaleNote } },
    { message: { role: 'user', content: [note, note] } },
    { message: { role: 'user', content: [note, { type: 'text', text: '<system-reminder>internal</system-reminder>' }] } },
    { message: { role: 'user', content: '  ' + scaleNote.replaceAll('x', '×') + '\n' } },
  ]) {
    assert.deepEqual(provider.normalizeMessage({ type: 'user', ...entry }, SESSION_ID), []);
  }
});

test('Claude scale notes leave tool results, real prompts and image-only turns intact', () => {
  const provider = new ClaudeSessionsProvider();
  const note = { type: 'text', text: scaleNote };
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } };
  const normalize = (content: unknown) => provider.normalizeMessage({ type: 'user', message: { role: 'user', content } }, SESSION_ID);
  const result = normalize([{ type: 'tool_result', tool_use_id: 'read', content: 'ok' }, note]);
  assert.deepEqual(result.map(m => [m.kind, m.content]), [['tool_result', 'ok']]);
  for (const prompt of ['', 'Describe this image']) {
    const rows = normalize([image, note, ...(prompt ? [{ type: 'text', text: prompt }] : [])]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, prompt);
    assert.deepEqual(rows[0].images, [{ data: 'data:image/png;base64,QUJD' }]);
  }
  for (const text of ['[Image: original design]', 'What does this mean?\n' + scaleNote, scaleNote + ' Explain.']) {
    assert.equal(normalize(text)[0].content, text);
  }
  assert.equal(normalize('<pasted_content id="a">\n' + scaleNote + '\n</pasted_content id="a">')[0].content, scaleNote);
});

test('claude history: base64 image blocks surface as user message images', () => {
  const provider = new ClaudeSessionsProvider();
  const entry = {
    uuid: 'u1',
    timestamp: '2026-07-03T10:00:00.000Z',
    message: {
      role: 'user',
      content: [
        { type: 'text', text: 'What is in this screenshot?' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'REVG' } },
      ],
    },
  };

  const messages = provider.normalizeMessage(entry, SESSION_ID);

  assert.equal(messages.length, 1);
  assert.equal(messages[0].kind, 'text');
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[0].content, 'What is in this screenshot?');
  assert.deepEqual(messages[0].images, [
    { data: 'data:image/png;base64,QUJD' },
    { data: 'data:image/jpeg;base64,REVG' },
  ]);
});

test('claude history: image-only user turns still produce a bubble', () => {
  const provider = new ClaudeSessionsProvider();
  const entry = {
    uuid: 'u2',
    timestamp: '2026-07-03T10:00:00.000Z',
    message: {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
      ],
    },
  };

  const messages = provider.normalizeMessage(entry, SESSION_ID);

  assert.equal(messages.length, 1);
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[0].content, '');
  assert.deepEqual(messages[0].images, [{ data: 'data:image/png;base64,QUJD' }]);
});

test('claude history: plain text user turns carry no images field', () => {
  const provider = new ClaudeSessionsProvider();
  const entry = {
    uuid: 'u3',
    timestamp: '2026-07-03T10:00:00.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
  };

  const messages = provider.normalizeMessage(entry, SESSION_ID);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].images, undefined);
});

test('claude history: file reference blocks restore non-image attachments', () => {
  const provider = new ClaudeSessionsProvider();
  const entry = {
    uuid: 'u4',
    timestamp: '2026-07-03T10:00:00.000Z',
    message: {
      role: 'user',
      content: [{
        type: 'text',
        text: appendFilesInputTag('Summarize this', [
          { path: 'C:/Users/x/.claudeweb/assets/brief.pdf', name: 'brief.pdf' },
        ]),
      }],
    },
  };

  const messages = provider.normalizeMessage(entry, SESSION_ID);
  assert.equal(messages[0].content, 'Summarize this');
  assert.deepEqual(messages[0].files, [
    { path: 'C:/Users/x/.claudeweb/assets/brief.pdf', name: 'brief.pdf' },
  ]);
});
