import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readTranscriptRows } from '@/modules/providers/list/claude/claude-transcript.service.js';
import { reverseJsonlLines } from '@/shared/utils.js';

const sessionId = 'images';
function prompt(text: string) {
  return JSON.stringify({ sessionId, type: 'user', message: { role: 'user', content: text } });
}

test('large Claude history keeps attachments, compacts tool output and resumes at a partial line', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-images-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'images.jsonl');
  const data = 'a'.repeat(512 * 1024);
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data } };
  const result = JSON.stringify({
    sessionId, type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read', content: [image] }] },
    toolUseResult: { type: 'image', file: { filePath: '/tmp/test.png', base64: data } },
  });
  const attachment = JSON.stringify({
    sessionId, type: 'user', message: { role: 'user', content: [image] },
  });
  const partial = Buffer.from(prompt('完成'));
  await writeFile(file, attachment + '\r\n' + (result + '\n').repeat(8));
  const split = partial.indexOf('成') + 1;
  await appendFile(file, partial.subarray(0, split));
  const rows = await readTranscriptRows(file, sessionId);
  assert.equal(rows.length, 9);
  assert.equal(rows[0].message.content[0].source.data, data);
  assert.equal(rows[1].toolUseResult.file.filePath, '/tmp/test.png');
  assert.equal(rows[1].message.content[0].content[0].source.media_type, 'image/png');
  assert.ok(JSON.stringify(rows.slice(1)).length < 4096);
  rows[1].message.content = 'mutated by caller';

  await appendFile(file, partial.subarray(split));
  const resumed = await readTranscriptRows(file, sessionId);
  assert.equal(resumed.length, 10);
  assert.equal(resumed[1].message.content[0].tool_use_id, 'read');
  assert.equal(resumed.at(-1)?.message.content, '完成');
  await appendFile(file, '\n' + prompt('next') + '\n');
  const finished = await readTranscriptRows(file, sessionId);
  assert.deepEqual(finished.slice(9).map(row => row.message.content), ['完成', 'next']);

  await rename(file, file + '.old');
  await writeFile(file, prompt('new') + '\n' + (result + '\n').repeat(9));
  const replaced = await readTranscriptRows(file, sessionId);
  assert.equal(replaced[0].message.content, 'new');
  assert.equal(replaced.length, 10);
  await writeFile(file, prompt('end') + '\n' + (result + '\n').repeat(9));
  assert.equal((await readTranscriptRows(file, sessionId))[0].message.content, 'end');
  await writeFile(file, prompt('short'));
  assert.equal((await readTranscriptRows(file, sessionId)).length, 1);
});

test('reverse metadata reads preserve line order and multibyte characters across blocks', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-metadata-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.jsonl');
  const lines = [prompt('first'), prompt('图'.repeat(140_000)), prompt('last')];
  await writeFile(file, lines.join('\r\n'));
  const reversed = [];
  for await (const line of reverseJsonlLines(file)) reversed.push(JSON.parse(line).message.content);
  assert.deepEqual(reversed, ['last', '图'.repeat(140_000), 'first']);
});
