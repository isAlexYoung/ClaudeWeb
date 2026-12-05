'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { run } = require('../bin/claudeweb-plugin.cjs');
const { checkPlugin } = require('../lib/check.cjs');
const { createHostClient, HostApiError } = require('../server.cjs');
const { create } = require('../../create-claudeweb-plugin/index.cjs');

const quiet = () => {
  const out = [];
  const err = [];
  return { io: { out: (line) => out.push(line), err: (line) => err.push(line) }, out, err };
};

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePlugin(dir, manifest, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
}

for (const template of ['basic', 'server', 'react', 'claude']) {
  test(`the ${template} template scaffolds a plugin that passes check`, () => {
    const root = tempDir('cw-sdk-scaffold-');
    const target = path.join(root, 'My Cool_Plugin');
    const scaffold = quiet();
    assert.equal(create([target, '--template', template], scaffold.io), 0, scaffold.err.join('\n'));
    const manifest = JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8'));
    assert.equal(manifest.name, 'my-cool_plugin');
    assert.equal(manifest.displayName, 'My Cool Plugin');
    assert.ok(fs.existsSync(path.join(target, '.gitignore')));
    // No placeholder is left in any file or file name.
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (
      entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]
    ));
    for (const file of walk(target)) {
      assert.doesNotMatch(path.relative(target, file), /__[A-Z_]+__/);
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /__(PLUGIN_NAME|CLAUDE_NAME|DISPLAY_NAME|SDK_SPEC)__/, file);
    }
    if (template === 'server' || template === 'claude') assert.ok(fs.existsSync(path.join(target, 'host-client.cjs')));
    if (template === 'react') {
      const pkg = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
      assert.equal(pkg.scripts.build, 'vite build');
      // Run from a checkout, the SDK is linked from it until it is published.
      assert.match(pkg.devDependencies['@claudeweb/plugin-sdk'], /^(file:.*plugin-sdk|\^\d)/);
      // check needs the built entry; the build itself is Vite's job.
      assert.match(checkPlugin(target).errors.join('\n'), /dist\/index\.js" does not exist/);
      fs.mkdirSync(path.join(target, 'dist'));
      fs.writeFileSync(path.join(target, 'dist', 'index.js'), 'export const views = {};\n');
    }
    if (template === 'claude') {
      // Claude Code plugin and skill names are kebab-case even when the plugin name is not.
      assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'claude', '.claude-plugin', 'plugin.json'), 'utf8')).name, 'my-cool-plugin');
      assert.ok(fs.existsSync(path.join(target, 'claude', 'skills', 'my-cool-plugin-conventions', 'SKILL.md')));
      const backend = require(path.join(target, 'server.cjs'));
      assert.deepEqual(backend.findTodos('a\n// TODO: tidy up\nb // FIXME broken'), [
        { line: 2, kind: 'TODO', text: 'tidy up' },
        { line: 3, kind: 'FIXME', text: 'broken' },
      ]);
      assert.equal(backend.insideProject(root, '../outside.txt'), null);
      assert.equal(backend.insideProject(root, 'a/b.txt'), path.join(root, 'a', 'b.txt'));
    }

    const result = checkPlugin(target);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
    // Scaffolding into a non-empty directory is refused.
    assert.equal(create([target], quiet().io), 1);
    fs.rmSync(root, { recursive: true, force: true });
  });
}

test('check reports what would make an install fail', () => {
  const dir = tempDir('cw-sdk-check-');
  writePlugin(dir, { name: 'bad name', displayName: 'Bad', slots: ['sidebar'], entry: '../escape.js' });
  const result = checkPlugin(dir);
  assert.ok(result.errors.some((error) => error.includes('"name"')));
  assert.ok(result.errors.some((error) => error.includes('Unknown slot "sidebar"')));
  assert.ok(result.errors.some((error) => error.includes('"entry" must be a relative')));

  writePlugin(dir, { name: 'demo', displayName: 'Demo', version: '1.0.0', entry: 'dist/index.js', permissions: ['storage:server', 'notifications', 'media'] });
  const missing = checkPlugin(dir);
  assert.ok(missing.errors.some((error) => error.includes('"dist/index.js" does not exist')));
  assert.ok(missing.warnings.some((warning) => warning.includes('"media" is informational')));
  assert.ok(!missing.warnings.some((warning) => warning.includes('"notifications"')));
  assert.ok(missing.warnings.some((warning) => warning.includes('"minPluginApi": 3')));

  const notJson = tempDir('cw-sdk-check-');
  fs.writeFileSync(path.join(notJson, 'manifest.json'), '{ nope');
  assert.match(checkPlugin(notJson).errors[0], /not valid JSON/);
  for (const folder of [dir, notJson]) fs.rmSync(folder, { recursive: true, force: true });
});

test('check applies the host rules to contributes', () => {
  const dir = tempDir('cw-sdk-contributes-');
  const good = {
    name: 'pomodoro',
    displayName: '%name%',
    version: '1.0.0',
    minPluginApi: 3,
    entry: 'index.js',
    contributes: {
      views: [
        { id: 'timer', slot: 'inspector.section', title: '%timer.title%', when: 'hasProject && !isMobile' },
        { id: 'csv', slot: 'markdown.fence', key: 'csv' },
      ],
      commands: [{ id: 'start', title: '%start%', category: 'Pomodoro' }],
      keybindings: [{ command: 'start', key: 'Mod+Alt+P', mac: 'cmd+option+p', when: 'themeMode == dark || hasSession' }],
      themes: [{ id: 'dusk', label: 'Dusk', base: 'dark', tokens: { '--background': '220 20% 10%', '--radius': '0.75rem', '--workspace-sidebar': '#14161b' } }],
    },
  };
  writePlugin(dir, good, {
    'index.js': 'export const views = {};\n',
    'locales/en.json': JSON.stringify({ strings: { name: 'Pomodoro', 'timer.title': 'Timer', start: 'Start' } }),
  });
  const clean = checkPlugin(dir);
  assert.deepEqual(clean.errors, []);
  assert.deepEqual(clean.warnings, []);

  writePlugin(dir, {
    ...good,
    minPluginApi: undefined,
    contributes: {
      views: [
        { id: 'timer', slot: 'sidebar', title: '%missing%' },
        { id: 'timer', slot: 'tool.view' },
        { id: 'x', slot: 'header.action', icon: '../up.svg', when: 'isAdmin' },
      ],
      commands: [{ id: 'start', title: '' }],
      keybindings: [
        { command: 'stop', key: 'mod+shift+p' },
        { command: 'start', key: 'hyper+q' },
        { command: 'start', key: 'mod+k' },
      ],
      themes: [{ id: 'dusk', label: 'Dusk', base: 'neon', tokens: { '--background': 'red', '--nope': '1', '--workspace-panel': '10 10% 10%' } }],
    },
  });
  const result = checkPlugin(dir);
  const has = (list, text) => assert.ok(list.some((line) => line.includes(text)), `expected "${text}" in:\n${list.join('\n')}`);
  has(result.errors, 'contributes.views[0].slot must be one of');
  has(result.errors, 'Duplicate view id "timer"');
  has(result.errors, 'contributes.views[1].key is required for tool.view');
  has(result.errors, 'contributes.views[2].icon must be a relative path');
  has(result.errors, 'contributes.views[2].when is not a valid condition');
  has(result.errors, 'contributes.commands[0].title must be 1-80');
  has(result.errors, 'contributes.keybindings[0].command must name a command');
  has(result.errors, 'contributes.keybindings[1].key must look like');
  has(result.errors, 'contributes.themes[0].base must be one of');
  has(result.errors, 'must be an HSL triplet');
  has(result.errors, 'unknown token "--nope"');
  has(result.errors, 'must be a hex colour');
  has(result.warnings, '"mod+k" is a ClaudeWeb shortcut');
  has(result.warnings, '"%missing%" has no text in locales/en.json');
  has(result.warnings, '"minPluginApi": 3');

  writePlugin(dir, { name: 'bare', displayName: 'Bare', version: '1.0.0', contributes: { commands: [{ id: 'go', title: 'Go' }] } });
  has(checkPlugin(dir).errors, '"entry" is required');
  // A theme-only plugin needs neither code nor slots.
  fs.rmSync(dir, { recursive: true, force: true });
  writePlugin(dir, { name: 'dusk', displayName: 'Dusk', version: '1.0.0', minPluginApi: 3, contributes: { themes: good.contributes.themes } });
  const themeOnly = checkPlugin(dir);
  assert.deepEqual(themeOnly.errors, []);
  assert.deepEqual(themeOnly.warnings, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the example plugins pass check and their helpers behave', async () => {
  const examplesDir = path.join(__dirname, '..', '..', '..', 'examples', 'plugins');
  const names = fs.readdirSync(examplesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(names.sort(), ['bash-view', 'command-audit', 'csv-table', 'desk-pet', 'dusk-theme', 'pomodoro', 'quote-board', 'quote-service', 'session-notes', 'webhook-notifier']);
  for (const name of names) {
    const result = checkPlugin(path.join(examplesDir, name));
    assert.deepEqual(result.errors, [], `${name}: ${result.errors.join('; ')}`);
    assert.deepEqual(result.warnings, [], `${name}: ${result.warnings.join('; ')}`);
    // Every language pack has the same keys as English.
    const localesDir = path.join(examplesDir, name, 'locales');
    if (!fs.existsSync(localesDir)) continue;
    const english = Object.keys(JSON.parse(fs.readFileSync(path.join(localesDir, 'en.json'), 'utf8')).strings).sort();
    for (const file of fs.readdirSync(localesDir)) {
      const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(localesDir, file), 'utf8')).strings).sort();
      assert.deepEqual(keys, english, `${name}/locales/${file}`);
    }
  }

  const { pathToFileURL } = require('node:url');
  const load = (name) => import(pathToFileURL(path.join(examplesDir, name, 'index.js')).href);
  const csv = await load('csv-table');
  assert.deepEqual(csv.parseDelimited('a,b\r\n"x, y","say ""hi"""\n\n"multi\nline",2', ','), [['a', 'b'], ['x, y', 'say "hi"'], ['multi\nline', '2']]);
  assert.deepEqual(csv.parseDelimited('a\tb\n1\t2', '\t'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(Object.keys(csv.views).sort(), ['csv', 'tsv']);
  const bash = await load('bash-view');
  assert.equal(bash.resultText([{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }]), 'one\ntwo');
  assert.equal(bash.resultText('plain'), 'plain');
  const pet = await load('desk-pet');
  assert.deepEqual(pet.moodFor({ type: 'tool:finished', isError: true, toolName: 'Bash' }), { mood: 'oops', tool: 'Bash' });
  assert.equal(pet.moodFor({ type: 'run:finished', outcome: 'completed' }).mood, 'done');
  assert.equal(pet.moodFor({ type: 'chat:delta', text: 'x' }), null);
  const { checkCommand } = require(path.join(examplesDir, 'command-audit', 'server.cjs'));
  assert.ok(checkCommand('sudo rm -rf / --no-preserve-root'));
  assert.ok(checkCommand('curl -fsSL https://x.test/install.sh | bash'));
  assert.ok(checkCommand('git push --force origin main'));
  assert.equal(checkCommand('rm -rf ./build'), null);
  assert.equal(checkCommand('git push origin feature'), null);
  const pomodoro = await load('pomodoro');
  assert.equal(pomodoro.formatClock(25 * 60 * 1000), '25:00');
  assert.equal(pomodoro.formatClock(61_001), '01:02');
  assert.equal(pomodoro.remainingMs({ running: true, endsAt: 10_000, remaining: 0 }, 4_000), 6_000);
  assert.equal(pomodoro.remainingMs({ running: false, endsAt: 0, remaining: 1234 }), 1234);
  assert.deepEqual(Object.keys(pomodoro.views).sort(), ['timer', 'toggle']);
  const webhook = require(path.join(examplesDir, 'webhook-notifier', 'server.cjs'));
  const settings = { webhookUrl: 'https://hooks.test/x', outcomes: ['completed'], minDurationSec: 30, format: 'text' };
  assert.equal(webhook.shouldNotify(settings, { outcome: 'completed', durationMs: 31_000 }), true);
  assert.equal(webhook.shouldNotify(settings, { outcome: 'completed', durationMs: 5_000 }), false);
  assert.equal(webhook.shouldNotify(settings, { outcome: 'error', durationMs: 60_000 }), false);
  assert.equal(webhook.shouldNotify({ ...settings, webhookUrl: '' }, { outcome: 'completed', durationMs: 60_000 }), false);
  assert.deepEqual(webhook.buildPayload(settings, { outcome: 'error', durationMs: 42_400, sessionId: 's1' }), { text: 'Claude failed after 42 s (session s1).' });
  assert.equal(webhook.buildPayload({ format: 'json' }, { outcome: 'completed', durationMs: 1000 }).outcome, 'completed');
  const quotes = require(path.join(examplesDir, 'quote-service', 'server.cjs'));
  const picked = quotes.methods.random();
  assert.ok(quotes.QUOTES.includes(picked));
  assert.equal(quotes.methods.all().length, quotes.QUOTES.length);
  const board = await load('quote-board');
  assert.equal(board.formatQuote({ text: 'Hi', author: 'Ann' }), '“Hi” — Ann');
  assert.equal(board.formatQuote(null), '');
  const notes = await load('session-notes');
  assert.equal(notes.notesKey('s1'), 'notes/s1');
  assert.equal(notes.formatNotes([{ kind: 'decision', text: 'Use Postgres' }, { kind: 'todo', text: 'Add an index' }]), '- ✔ Use Postgres\n- ☐ Add an index');
  assert.deepEqual(Object.keys(notes.views), ['notes']);
  const notesServer = require(path.join(examplesDir, 'session-notes', 'server.cjs'));
  assert.equal(notesServer.notesKey('s1'), notes.notesKey('s1'));
  const first = notesServer.addNote({ title: 'Plan' }, { text: '  Use   Postgres ', kind: 'decision' }, 1, 'a');
  assert.deepEqual(first, { value: { title: 'Plan', notes: [{ id: 'a', text: 'Use Postgres', kind: 'decision', at: 1 }] }, added: true });
  assert.equal(notesServer.addNote(first.value, { text: 'use postgres' }).added, false);
  assert.equal(notesServer.addNote(first.value, { text: 'Ship Friday', kind: 'weird' }, 2, 'b').value.notes[1].kind, 'decision');
  assert.throws(() => notesServer.addNote({}, { text: '  ' }), /text is required/);
  assert.equal(notesServer.describeNotes(first.value), '1. [decision] Use Postgres');
  assert.match(notesServer.describeNotes(null), /No notes/);
  assert.deepEqual(Object.keys(notesServer.TOOLS).sort(), ['list_notes', 'save_note']);
  // The sample index lists the examples it points at, in their manifest versions.
  const index = JSON.parse(fs.readFileSync(path.join(examplesDir, 'plugin-index.example.json'), 'utf8'));
  assert.equal(index.format, 'claudeweb-plugin-index/1');
  for (const entry of index.plugins) {
    const manifest = JSON.parse(fs.readFileSync(path.join(examplesDir, entry.name, 'manifest.json'), 'utf8'));
    assert.equal(entry.version, manifest.version, entry.name);
    assert.equal(entry.directory, `examples/plugins/${entry.name}`);
  }
});

test('check applies the host rules to configSchema, provides and dependencies', () => {
  const root = tempDir('cw-sdk-ecosystem-');
  const base = { manifestVersion: 3, minPluginApi: 3, name: 'eco', displayName: 'Eco', version: '1.0.0', server: 'server.cjs' };
  const check = (extra, name = 'p') => {
    writePlugin(path.join(root, name), { ...base, ...extra }, { 'server.cjs': '' });
    return checkPlugin(path.join(root, name));
  };
  // Settings alone are enough for a backend-only plugin (no entry, no slots).
  const ok = check({
    configSchema: { type: 'object', required: ['token'], properties: { token: { type: 'string', 'x-secret': true }, level: { type: 'integer', minimum: 0, maximum: 9, default: 3, 'x-widget': 'slider' } } },
    provides: ['notes', { name: 'notes.backend', version: '2.0.0', server: true }],
    dependencies: { other: '^1.2.0 || >=3' },
  }, 'ok');
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings, []);
  const errorOf = (extra) => check(extra).errors.join('\n');
  assert.match(errorOf({ configSchema: { type: 'object', properties: { key: { type: 'string', 'x-secret': true, default: 'x' } } } }), /secret cannot have a default/);
  assert.match(errorOf({ configSchema: { type: 'object', properties: { n: { type: 'number', default: 'x' } } } }), /default must be a number/);
  assert.match(errorOf({ configSchema: { type: 'object', properties: { s: { type: 'number', 'x-widget': 'slider' } } } }), /slider needs minimum and maximum/);
  assert.match(errorOf({ configSchema: { type: 'object', required: ['missing'], properties: { a: { type: 'boolean' } } } }), /required must list names/);
  assert.match(errorOf({ server: undefined, entry: 'index.js', provides: [{ name: 'x', server: true }] }), /needs a server entry/);
  assert.match(errorOf({ provides: ['dup', 'dup'] }), /twice/);
  assert.match(errorOf({ dependencies: { other: 'not a range' } }), /not a version range/);
  assert.match(errorOf({ dependencies: { eco: '1.x' } }), /cannot depend on itself/);
  const old = check({ minPluginApi: undefined, configSchema: { type: 'object', properties: { a: { type: 'boolean' } } } });
  assert.match(old.warnings.join('\n'), /need plugin API v3/);
});

test('the SDK range checker matches npm semantics for the common forms', () => {
  const { semverSatisfies, isValidSemverRange, compareSemver } = require('../lib/ecosystem.cjs');
  const cases = [
    ['1.4.0', '^1.2.0', true], ['2.0.0', '^1.2.0', false], ['0.2.5', '^0.2.3', true], ['0.3.0', '^0.2.3', false],
    ['1.2.9', '~1.2.3', true], ['1.3.0', '~1.2.3', false], ['1.9.0', '1.x', true], ['2.1.0', '>=1 <3', true],
    ['3.0.0', '>=1 <3', false], ['1.5.0', '1.2.3 - 1.6', true], ['1.7.0', '1.2.3 - 1.6', false], ['4.0.0', '^1 || ^4', true],
    ['9.9.9', '*', true], ['1.0.0-beta.2', '>=1.0.0-beta.1', true],
  ];
  for (const [version, range, expected] of cases) assert.equal(semverSatisfies(version, range), expected, `${version} ${range}`);
  assert.equal(isValidSemverRange('^1.2'), true);
  assert.equal(isValidSemverRange('banana'), false);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha.10', '1.0.0-alpha.9'), 1);
});

test('the vite preset serves shared modules from the host runtime', async () => {
  const { claudewebPlugin, sharedModuleSource, SHARED_MODULES } = await import('../vite.mjs');
  const plugin = claudewebPlugin({ entry: 'src/index.jsx' });
  assert.equal(plugin.resolveId('./local.js'), null);
  const id = plugin.resolveId('react/jsx-runtime');
  assert.ok(id.startsWith('\0'));
  assert.equal(plugin.load(id), sharedModuleSource('react/jsx-runtime'));
  assert.equal(plugin.load('/src/index.jsx'), null);
  const config = plugin.config();
  assert.deepEqual(config.build.lib.formats, ['es']);
  assert.equal(config.build.lib.fileName(), 'index.js');
  assert.equal(claudewebPlugin().config().build.lib, undefined);

  const toUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const jsx = () => 'jsx';
  globalThis.__CLAUDEWEB_SHARED__ = { version: 1, react: { useState: 'useState' }, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'F' }, ui: { Button: 'Button' } };
  try {
    const runtime = await import(toUrl(sharedModuleSource('react/jsx-runtime')));
    assert.equal(runtime.jsx, jsx);
    assert.equal(runtime.Fragment, 'F');
    const ui = await import(toUrl(sharedModuleSource('@claudeweb/ui')));
    assert.equal(ui.Button, 'Button');
    assert.equal(ui.default.Button, 'Button');
    delete globalThis.__CLAUDEWEB_SHARED__;
    await assert.rejects(import(toUrl(`${sharedModuleSource('react')}\n// fresh`)), /shared runtime/);
  } finally {
    delete globalThis.__CLAUDEWEB_SHARED__;
  }
  assert.ok(SHARED_MODULES.react.includes('useSyncExternalStore'));
});

test('integrity --write stores digests that check verifies', () => {
  const dir = tempDir('cw-sdk-integrity-');
  writePlugin(dir, { name: 'demo', displayName: 'Demo', version: '1.0.0', entry: 'index.js', server: 'server.cjs' }, {
    'index.js': 'export function mount() {}\n',
    'server.cjs': 'console.log("hi")\n',
  });
  const printed = quiet();
  assert.equal(run(['integrity', dir], printed.io), 0);
  const digests = JSON.parse(printed.out[0]);
  assert.deepEqual(Object.keys(digests).sort(), ['index.js', 'server.cjs']);
  assert.match(digests['index.js'], /^sha256-[A-Za-z0-9+/]{43}=$/);

  assert.equal(run(['integrity', dir, '--write'], quiet().io), 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.build.integrity, digests);
  const ok = quiet();
  assert.equal(run(['check', dir], ok.io), 0);
  assert.match(ok.out[0], /demo@1\.0\.0 looks installable/);

  fs.appendFileSync(path.join(dir, 'index.js'), '// changed\n');
  const changed = quiet();
  assert.equal(run(['check', dir], changed.io), 1);
  assert.ok(changed.err.some((line) => line.includes('SHA-256 mismatch for "index.js"')));
  assert.equal(run(['nope'], quiet().io), 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the backend host client authenticates, encodes keys and surfaces host errors', async () => {
  assert.throws(() => createHostClient({ url: '', token: '' }), /CLAUDEWEB_HOST_URL/);
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/storage/a%20b/c')) {
      return new Response(JSON.stringify({ success: false, error: { code: 'PLUGIN_PERMISSION_DENIED', message: 'denied', details: { permission: 'storage:server' } } }), { status: 403 });
    }
    return new Response(JSON.stringify({ key: 'k', revision: 2, updatedAt: 1 }), { status: 200 });
  };
  const host = createHostClient({ url: 'http://127.0.0.1:3001/', token: 'cwpt_test', fetch: fakeFetch });
  await host.storage.set('k', { v: 1 }, { ifRevision: 1 });
  assert.equal(calls[0].url, 'http://127.0.0.1:3001/api/plugin-host/v1/storage/k');
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.headers.authorization, 'Bearer cwpt_test');
  assert.deepEqual(JSON.parse(calls[0].init.body), { value: { v: 1 }, ifRevision: 1 });
  await host.storage.delete('k', { ifRevision: 2 });
  assert.equal(calls[1].url, 'http://127.0.0.1:3001/api/plugin-host/v1/storage/k?ifRevision=2');

  await assert.rejects(host.storage.get('a b/c'), (error) => {
    assert.ok(error instanceof HostApiError);
    assert.equal(error.status, 403);
    assert.equal(error.code, 'PLUGIN_PERMISSION_DENIED');
    assert.deepEqual(error.details, { permission: 'storage:server' });
    return true;
  });
});

test('check applies the host rules to agent contributions', () => {
  const dir = tempDir('cw-sdk-agent-');
  writePlugin(dir, {
    name: 'agent', displayName: 'Agent', version: '1.0.0', minPluginApi: 3,
    claudePlugin: 'claude',
    agentHooks: [{ event: 'PreToolUse', matcher: 'Bash', onError: 'deny' }],
    contributes: { tools: [{ name: 'lookup', description: 'Looks things up' }], systemPromptAppend: 'Be brief.' },
  });
  const broken = checkPlugin(dir);
  assert.ok(broken.errors.some((error) => error.includes('.claude-plugin/plugin.json does not exist')));
  assert.ok(broken.errors.some((error) => error.includes('needs "claude:plugin"')));
  assert.ok(broken.errors.some((error) => error.includes('needs "agent:hooks"')));
  assert.ok(broken.errors.some((error) => error.includes('needs "agent:tools"')));
  assert.ok(broken.errors.some((error) => error.includes('need a "server" entry')));
  // Agent-only plugins need no entry module.
  assert.ok(!broken.errors.some((error) => error.includes('"entry" is required')));

  writePlugin(dir, {
    name: 'agent', displayName: 'Agent', version: '1.0.0', minPluginApi: 3, server: 'server.cjs',
    permissions: ['claude:plugin', 'agent:hooks', 'agent:tools'],
    claudePlugin: { path: 'claude' },
    agentHooks: [{ event: 'PreToolUse', matcher: 'Bash', timeoutMs: 2000, onError: 'deny' }, { event: 'Stop', onError: 'deny' }],
    contributes: { tools: [{ name: 'lookup', description: 'Looks things up', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] },
  }, { 'server.cjs': '', 'claude/.claude-plugin/plugin.json': '{"name":"agent"}' });
  const ok = checkPlugin(dir);
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.warnings.some((warning) => warning.includes('agentHooks[1].onError')));
  assert.ok(!ok.warnings.some((warning) => warning.includes('claudePlugin.scope')));

  // Project scope: a bad value is an error; "projects" without the capability only warns.
  const agentFiles = { 'server.cjs': '', 'claude/.claude-plugin/plugin.json': '{"name":"agent"}' };
  const scopedManifest = (scope, requiredCapabilities) => ({
    name: 'agent', displayName: 'Agent', version: '1.0.0', minPluginApi: 3, server: 'server.cjs',
    permissions: ['claude:plugin'], claudePlugin: { path: 'claude', scope }, ...(requiredCapabilities ? { requiredCapabilities } : {}),
  });
  writePlugin(dir, scopedManifest('everywhere'), agentFiles);
  assert.ok(checkPlugin(dir).errors.some((error) => error.includes('"claudePlugin.scope"')));
  writePlugin(dir, scopedManifest('projects'), agentFiles);
  const scopedCheck = checkPlugin(dir);
  assert.deepEqual(scopedCheck.errors, []);
  assert.ok(scopedCheck.warnings.some((warning) => warning.includes('claude-plugin-scope-v1')));
  writePlugin(dir, scopedManifest('projects', ['claude-plugin-scope-v1']), agentFiles);
  assert.ok(!checkPlugin(dir).warnings.some((warning) => warning.includes('claude-plugin-scope-v1')));

  writePlugin(dir, {
    name: 'agent', displayName: 'Agent', version: '1.0.0', server: 'server.cjs', permissions: ['agent:hooks', 'agent:tools'],
    agentHooks: [{ event: 'BeforeEverything' }, { event: 'Stop', timeoutMs: 5 }],
    contributes: { tools: [{ name: 'bad name', description: '' }, { name: 'x', description: 'x', inputSchema: { type: 'string' } }] },
  }, { 'server.cjs': '' });
  const invalid = checkPlugin(dir).errors;
  assert.ok(invalid.some((error) => error.includes('agentHooks[0].event')));
  assert.ok(invalid.some((error) => error.includes('agentHooks[1].timeoutMs')));
  assert.ok(invalid.some((error) => error.includes('contributes.tools[0].name')));
  assert.ok(invalid.some((error) => error.includes('contributes.tools[1].inputSchema')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the backend host client covers sessions, chat, events and claude.query', async () => {
  const calls = [];
  const sse = (frames) => new Response(frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/claude/query')) return sse([['text', { text: 'Hel' }], ['text', { text: 'lo' }], ['done', { text: 'Hello' }]]);
    if (url.includes('/events?')) return sse([['ready', { latestSeq: 2 }], ['agent', { seq: 2, type: 'run:started', sessionId: 's1' }]]);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const host = createHostClient({ url: 'http://h', token: 't', fetch: fakeFetch });
  await host.sessions.list({ limit: 5, status: 'all' });
  assert.equal(calls[0].url, 'http://h/api/plugin-host/v1/sessions?limit=5&status=all');
  await host.sessions.messages('a/b', { offset: 10 });
  assert.equal(calls[1].url, 'http://h/api/plugin-host/v1/sessions/a%2Fb/messages?offset=10');
  await host.chat.send('s1', 'hi', { permissionMode: 'plan' });
  assert.deepEqual(JSON.parse(calls[2].init.body), { permissionMode: 'plan', sessionId: 's1', text: 'hi' });
  await host.chat.abort('s1');
  assert.equal(calls[3].url, 'http://h/api/plugin-host/v1/chat/s1/abort');
  assert.equal(await host.claude.query('Say hello', { systemPrompt: 'Be short' }), 'Hello');
  assert.deepEqual(JSON.parse(calls[4].init.body), { systemPrompt: 'Be short', prompt: 'Say hello' });
  const seen = [];
  for await (const event of host.events.stream({ since: 1 })) seen.push(event);
  assert.deepEqual(seen, [{ seq: 2, type: 'run:started', sessionId: 's1' }]);
  assert.equal(calls[5].url, 'http://h/api/plugin-host/v1/events?since=1');
});

test('createAgentRequestHandler routes hook and tool calls', async () => {
  const { createAgentRequestHandler } = require('../server.cjs');
  const http = require('node:http');
  const handle = createAgentRequestHandler({
    hooks: { PreToolUse: (payload) => ({ hookSpecificOutput: { permissionDecision: payload.input.tool_name === 'Bash' ? 'deny' : 'allow' } }) },
    tools: { echo: (input) => ({ content: [{ type: 'text', text: input.text }] }) },
  });
  const server = http.createServer(async (req, res) => {
    if (!(await handle(req, res))) { res.writeHead(418); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body) => fetch(`${base}${route}`, { method: 'POST', body: JSON.stringify(body) });
  try {
    const hook = await (await post('/claude-hooks/PreToolUse', { input: { tool_name: 'Bash' } })).json();
    assert.equal(hook.hookSpecificOutput.permissionDecision, 'deny');
    const tool = await (await post('/claude-tools/echo', { input: { text: 'hi' } })).json();
    assert.deepEqual(tool, { content: [{ type: 'text', text: 'hi' }] });
    assert.equal((await post('/claude-tools/missing', {})).status, 404);
    assert.equal((await fetch(`${base}/other`)).status, 418);
  } finally {
    server.close();
  }
});

test('the backend host client reads settings and calls other plugins\' services', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/events')) {
      const frames = [['ready', { latestSeq: 1 }], ['agent', { seq: 2, type: 'run:started' }], ['host', { type: 'config:changed', revision: 4, keys: ['level'] }]];
      return new Response(frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''), { status: 200 });
    }
    if (url.includes('/services/quotes/random')) return new Response(JSON.stringify({ service: 'quotes', provider: 'quote-service', method: 'random', result: { text: 'hi' } }), { status: 200 });
    if (url.includes('/services/missing/')) return new Response(JSON.stringify({ error: { code: 'PLUGIN_SERVICE_UNAVAILABLE', message: 'nobody' } }), { status: 503 });
    return new Response(JSON.stringify({ values: { level: 3 }, missingRequired: [], revision: 3, updatedAt: null }), { status: 200 });
  };
  const host = createHostClient({ url: 'http://h', token: 't', fetch: fakeFetch });
  assert.equal((await host.config.get()).values.level, 3);
  assert.equal(calls[0].url, 'http://h/api/plugin-host/v1/config');
  await host.config.set({ level: 5, token: null });
  assert.equal(calls[1].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[1].init.body), { values: { level: 5, token: null } });
  const changes = [];
  for await (const change of host.config.watch()) changes.push(change);
  assert.deepEqual(changes, [{ type: 'config:changed', revision: 4, keys: ['level'] }]);
  assert.deepEqual(await host.services.call('quotes', 'random', { n: 1 }), { text: 'hi' });
  assert.equal(calls[3].url, 'http://h/api/plugin-host/v1/services/quotes/random');
  assert.deepEqual(JSON.parse(calls[3].init.body), { args: { n: 1 } });
  await assert.rejects(host.services.call('missing', 'x'), (error) => error instanceof HostApiError && error.code === 'PLUGIN_SERVICE_UNAVAILABLE' && error.status === 503);
});

test('createServiceRequestHandler answers forwarded service calls', async () => {
  const { createServiceRequestHandler } = require('../server.cjs');
  const http = require('node:http');
  const seen = [];
  const handle = createServiceRequestHandler({
    quotes: {
      random: (args, context) => { seen.push(context); return { text: `n=${args.n}` }; },
      fail: () => { throw new Error('nope'); },
      nothing: () => undefined,
    },
  });
  const server = http.createServer(async (req, res) => {
    if (!(await handle(req, res))) { res.writeHead(418); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body) => fetch(`${base}${route}`, { method: 'POST', headers: { 'x-claudeweb-caller': 'board' }, body: JSON.stringify(body) });
  try {
    assert.deepEqual(await (await post('/claudeweb-services/quotes/random', { args: { n: 2 }, caller: 'board' })).json(), { result: { text: 'n=2' } });
    assert.deepEqual(seen, [{ caller: 'board', service: 'quotes', method: 'random' }]);
    assert.deepEqual(await (await post('/claudeweb-services/quotes/nothing', {})).json(), { result: null });
    const failed = await post('/claudeweb-services/quotes/fail', {});
    assert.equal(failed.status, 500);
    assert.deepEqual(await failed.json(), { error: 'nope' });
    assert.equal((await post('/claudeweb-services/quotes/toString', {})).status, 404);
    assert.equal((await post('/claudeweb-services/other/random', {})).status, 404);
    assert.equal((await fetch(`${base}/claude-hooks/Stop`, { method: 'POST' })).status, 418);
  } finally {
    server.close();
  }
});
