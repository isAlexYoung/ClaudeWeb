import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { AppError } from '@/shared/utils.js';

import { createPluginIndexService, parsePluginIndex, PLUGIN_INDEX_FORMAT } from '../plugin-index.service.js';
import { fileMatchesIntegrity } from '../plugin-sources.service.js';
import { indexEntrySource } from '../plugins.service.js';

// Isolate HOME before importing the registry, which binds ~/.claude-code-ui at module load.
const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-pin-home-'));
const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const registry = await import('../plugin-registry.service.js');

process.on('exit', () => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(fixtureHome, { recursive: true, force: true });
});

const COMMIT = 'a'.repeat(40);
const SHA512 = `sha512-${crypto.createHash('sha512').update('x').digest('base64')}`;

test('an index entry may pin a git source to a commit and an npm source to a digest; a bad pin drops the entry', () => {
  const { entries } = parsePluginIndex({
    format: PLUGIN_INDEX_FORMAT,
    plugins: [
      { name: 'git-pinned', source: 'https://github.com/o/a#v1', version: '1.0.0', commit: COMMIT.toUpperCase() },
      { name: 'npm-pinned', source: 'npm:cw-b@1.0.0', version: '1.0.0', integrity: SHA512 },
      { name: 'loose', source: 'https://github.com/o/c', version: '1.0.0' },
      { name: 'short-commit', source: 'https://github.com/o/d', version: '1.0.0', commit: 'abc1234' },
      { name: 'commit-on-npm', source: 'npm:cw-e', version: '1.0.0', commit: COMMIT },
      { name: 'digest-on-git', source: 'https://github.com/o/f', version: '1.0.0', integrity: SHA512 },
      { name: 'md5', source: 'npm:cw-g', version: '1.0.0', integrity: 'md5-AAAA' },
    ],
  });
  assert.deepEqual(entries.map((entry) => entry.name), ['git-pinned', 'npm-pinned', 'loose']);
  assert.equal(entries[0].commit, COMMIT);
  assert.equal(entries[1].integrity, SHA512);
  assert.equal(entries[2].commit, null);
  assert.equal(entries[2].integrity, null);

  // A pinned git entry is fetched at its commit, whatever ref its URL names.
  assert.deepEqual(indexEntrySource({ ...entries[0], directory: 'plugins/a' }), {
    source: `https://github.com/o/a#${COMMIT}`,
    options: { directory: 'plugins/a', expect: { commit: COMMIT } },
  });
  assert.deepEqual(indexEntrySource(entries[1]), { source: 'npm:cw-b@1.0.0', options: { directory: null, expect: { integrity: SHA512 } } });
  assert.deepEqual(indexEntrySource(entries[2]), { source: 'https://github.com/o/c', options: { directory: null, expect: {} } });
});

test('Discover marks which entries are pinned', async () => {
  const document = JSON.stringify({
    format: PLUGIN_INDEX_FORMAT,
    plugins: [
      { name: 'pinned', source: 'https://github.com/o/a', version: '1.0.0', commit: COMMIT },
      { name: 'loose', source: 'https://github.com/o/c', version: '1.0.0' },
    ],
  });
  const index = createPluginIndexService({
    readUrls: () => ['https://i.test/index.json'],
    saveUrls: () => {},
    listInstalled: () => [],
    hostApiVersion: 3,
    fetch: (async () => new Response(document, { status: 200 })) as typeof fetch,
  });
  const listing = await index.list();
  assert.deepEqual(listing.plugins.map((plugin) => [plugin.name, plugin.pinned]), [['pinned', true], ['loose', false]]);
});

test('a downloaded package is checked against the pinned digest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pin-digest-'));
  const file = path.join(dir, 'p.tgz');
  fs.writeFileSync(file, 'x');
  assert.equal(fileMatchesIntegrity(file, SHA512), true);
  assert.equal(fileMatchesIntegrity(file, `sha256-${crypto.createHash('sha256').update('x').digest('base64')}`), true);
  fs.writeFileSync(file, 'y');
  assert.equal(fileMatchesIntegrity(file, SHA512), false);
  assert.equal(fileMatchesIntegrity(file, 'not-an-sri'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a git source installs at the pinned commit, and a checkout on another commit is refused before it is used', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pin-git-'));
  const repo = path.join(sandbox, 'repo');
  fs.mkdirSync(repo);
  const git = (args: string[]) => execFileSync('git', args, {
    cwd: repo,
    stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.test' },
  }).toString().trim();
  const commitVersion = (version: string) => {
    fs.writeFileSync(path.join(repo, 'manifest.json'), JSON.stringify({ name: 'pinned-demo', displayName: 'Pinned demo', version, entry: 'index.js', build: { mode: 'prebuilt' } }));
    fs.writeFileSync(path.join(repo, 'index.js'), `export const version = '${version}';\n`);
    git(['add', '.']);
    git(['commit', '-m', version]);
    return git(['rev-parse', 'HEAD']);
  };
  try {
    git(['init']);
    const v1 = commitVersion('1.0.0');
    commitVersion('2.0.0');
    const url = pathToFileURL(repo).href;

    // The newest commit is 2.0.0, but the index pinned 1.0.0.
    const installed = await registry.installPluginFromSource(`${url}#${v1}`, { expect: { commit: v1 } }) as { version: string };
    assert.equal(installed.version, '1.0.0');
    await registry.uninstallPlugin('pinned-demo');

    // Fetched without the pin, the checkout is on 2.0.0: refused, and nothing is left behind.
    await assert.rejects(
      registry.stagePluginForReview(url, { expect: { commit: v1 } }),
      (error: unknown) => error instanceof AppError && error.code === 'PLUGIN_INTEGRITY_MISMATCH' && /pinned/.test(error.message),
    );
    assert.deepEqual(fs.readdirSync(registry.getPluginsDir()).filter((name) => name.startsWith('.tmp-')), []);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
