import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ENVIRONMENT_MEMORY, seedClaudeEnvironmentMemory } from '../claude-memory.service.js';

async function tempHome() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'cw-claude-memory-'));
}
const memory = (home: string) => fs.readFile(path.join(home, '.claude', 'CLAUDE.md'), 'utf8');
const now = () => new Date('2026-11-29T00:00:00Z');

test('a fresh install gets the environment note in a new user memory', async (t) => {
  const home = await tempHome();
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  assert.equal(await seedClaudeEnvironmentMemory({ homeDirectory: home, now }), 'added');
  const text = await memory(home);
  assert.ok(text.includes(ENVIRONMENT_MEMORY));
  assert.match(text, /Linux server/);
  assert.match(text, /CMCP \(built on MCP\)/);
  // The note lives in the user's own memory, so it speaks as them.
  assert.match(text, /my local computer/);
  assert.match(text, /MCP is off by default in Chat mode and on by default in Code mode/);
  assert.doesNotMatch(text, /\bthe user\b|user's/i);
  assert.equal(await seedClaudeEnvironmentMemory({ homeDirectory: home, now }), 'unchanged');
  assert.equal(await memory(home), text, 'a second start writes nothing');
});

test("the user's own memory is kept and the note goes after it", async (t) => {
  const home = await tempHome();
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), '# My rules\n\nAnswer in Chinese.\n\n\n', 'utf8');
  assert.equal(await seedClaudeEnvironmentMemory({ homeDirectory: home, now }), 'added');
  const text = await memory(home);
  assert.ok(text.startsWith('# My rules\n\nAnswer in Chinese.\n\n<!-- claudeweb:environment -->\n'));
  assert.ok(text.endsWith('<!-- /claudeweb:environment -->\n'));
});

test('a removed note stays removed, and an outdated one is refreshed in place', async (t) => {
  const home = await tempHome();
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await seedClaudeEnvironmentMemory({ homeDirectory: home, now });
  const file = path.join(home, '.claude', 'CLAUDE.md');

  await fs.writeFile(file, '# Mine only\n', 'utf8');
  assert.equal(await seedClaudeEnvironmentMemory({ homeDirectory: home, now }), 'kept-removed');
  assert.equal(await memory(home), '# Mine only\n');

  await fs.writeFile(file, 'before\n<!-- claudeweb:environment -->\nold words\n<!-- /claudeweb:environment -->\nafter\n', 'utf8');
  assert.equal(await seedClaudeEnvironmentMemory({ homeDirectory: home, now }), 'updated');
  const text = await memory(home);
  assert.ok(text.startsWith('before\n<!-- claudeweb:environment -->\n## Where you are running'));
  assert.ok(text.endsWith('<!-- /claudeweb:environment -->\nafter\n'));
});
