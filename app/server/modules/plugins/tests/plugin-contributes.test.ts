import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { AppError } from '@/shared/utils.js';

import {
  isValidThemeTokenValue,
  localeCodesFromFiles,
  normalizeKeyChord,
  validateAndNormalizeContributes,
  validateWhenClause,
} from '../plugin-contributes.js';

// Isolate HOME before importing the registry, which binds ~/.claude-code-ui at module load.
const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-contrib-home-'));
const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const {
  getPluginsConfig,
  normalizeManifestSlots,
  registerDevPlugin,
  savePluginContributionPreferences,
  scanPlugins,
  validateManifest,
  verifyPluginArtifacts,
} = await import('../plugin-registry.service.js');

process.on('exit', () => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(fixtureHome, { recursive: true, force: true });
});

const contributes = {
  views: [
    { id: 'timer', slot: 'inspector.section', title: '%timer%', when: 'hasProject && !isMobile', order: 5 },
    { id: 'csv', slot: 'markdown.fence', key: 'csv' },
  ],
  commands: [{ id: 'start', title: 'Start', category: 'Pomodoro' }, { id: 'stop', title: 'Stop' }],
  keybindings: [{ command: 'start', key: 'Shift+Mod+P', mac: 'cmd+option+p', when: 'themeMode == dark' }],
  themes: [{ id: 'dusk', label: 'Dusk', base: 'dark', tokens: { '--background': ' 220  20% 10% ', '--radius': '0.75rem', '--workspace-sidebar': '#14161b' } }],
};

test('contributes are validated and normalized', () => {
  const result = validateAndNormalizeContributes(contributes);
  assert.equal(result.valid, true);
  if (!result.valid) return;
  const { views, commands, keybindings, themes } = result.contributes;
  assert.deepEqual(views[0], { id: 'timer', slot: 'inspector.section', key: null, order: 5, title: '%timer%', icon: null, when: 'hasProject && !isMobile' });
  assert.equal(views[1].title, 'csv', 'the id stands in for a missing title');
  assert.equal(views[1].order, 100);
  assert.equal(commands[1].category, null);
  assert.deepEqual(keybindings[0], { command: 'start', key: 'mod+shift+p', mac: 'meta+alt+p', when: 'themeMode == dark' });
  assert.equal(themes[0].tokens['--background'], '220 20% 10%');
  assert.deepEqual(validateAndNormalizeContributes(undefined), { valid: true, contributes: { views: [], commands: [], keybindings: [], themes: [] } });
});

test('invalid contributes are rejected with the field that is wrong', () => {
  const cases: Array<[unknown, string]> = [
    [[], 'contributes must be an object'],
    [{ views: [{ id: 'a', slot: 'sidebar' }] }, 'contributes.views[0].slot'],
    [{ views: [{ id: 'a', slot: 'tool.view' }] }, 'key is required for tool.view'],
    [{ views: [{ id: 'a', slot: 'header.action' }, { id: 'a', slot: 'header.action' }] }, 'Duplicate view id "a"'],
    [{ views: [{ id: 'a', slot: 'header.action', icon: '../x.svg' }] }, 'icon must be a relative path'],
    [{ views: [{ id: 'a', slot: 'header.action', icon: 'https://x/y.svg' }] }, 'icon must be a relative path'],
    [{ views: [{ id: 'a', slot: 'header.action', when: 'isAdmin' }] }, 'when is not a valid condition'],
    [{ views: Array.from({ length: 33 }, (_, index) => ({ id: `v${index}`, slot: 'header.action' })) }, 'at most 32'],
    [{ commands: [{ id: 'a', title: '' }] }, 'contributes.commands[0].title'],
    [{ commands: [{ id: 'a', title: 'A' }], keybindings: [{ command: 'b', key: 'mod+b' }] }, 'must name a command'],
    [{ commands: [{ id: 'a', title: 'A' }], keybindings: [{ command: 'a', key: 'hyper+b' }] }, 'key must look like'],
    [{ themes: [{ id: 't', label: 'T', base: 'neon', tokens: { '--background': '0 0% 0%' } }] }, 'base must be one of'],
    [{ themes: [{ id: 't', label: 'T', base: 'dark', tokens: { '--nope': '1' } }] }, 'unknown token "--nope"'],
    [{ themes: [{ id: 't', label: 'T', base: 'dark', tokens: { '--workspace-panel': '0 0% 0%' } }] }, 'hex colour'],
  ];
  for (const [raw, message] of cases) {
    const result = validateAndNormalizeContributes(raw);
    assert.equal(result.valid, false, message);
    if (!result.valid) assert.ok(result.error.includes(message), `"${result.error}" should mention "${message}"`);
  }
});

test('when clauses, chords, theme values and locale files follow the documented rules', () => {
  assert.equal(validateWhenClause('(hasProject || hasSession) && !isRunning'), '(hasProject || hasSession) && !isRunning');
  assert.equal(validateWhenClause('locale == fa-AF'), 'locale == fa-AF');
  assert.equal(validateWhenClause('(hasProject'), false);
  assert.equal(validateWhenClause('hasProject; alert(1)'), false);
  assert.equal(normalizeKeyChord('Alt+Ctrl+F12'), 'ctrl+alt+f12');
  assert.equal(normalizeKeyChord('mod+mod+k'), null);
  assert.equal(normalizeKeyChord('mod+'), null);
  assert.equal(isValidThemeTokenValue('--primary', '210deg 40% 50%'), true);
  assert.equal(isValidThemeTokenValue('--primary', 'red; background:url(x)'), false);
  assert.equal(isValidThemeTokenValue('--radius', '12px'), true);
  assert.deepEqual(localeCodesFromFiles(['en.json', 'zh-CN.json', 'fa-AF.json', 'notes.txt', '../x.json', 'EN.json']).sort(), ['en', 'fa-AF', 'zh-CN']);
});

test('views and commands need an entry module', () => {
  const base = { name: 'demo', displayName: 'Demo', slots: ['tab'] };
  assert.equal(validateManifest({ ...base, entry: 'index.js', contributes }).valid, true);
  const missing = validateManifest({ name: 'demo', displayName: 'Demo', fonts: [], contributes: { commands: [{ id: 'a', title: 'A' }] } });
  assert.equal(missing.valid, false);
  // A theme-only plugin needs no code and gets no implicit tab page.
  const themeOnlyManifest = { name: 'dusk', displayName: 'Dusk', contributes: { themes: contributes.themes } };
  assert.equal(validateManifest(themeOnlyManifest).valid, true);
  assert.deepEqual(normalizeManifestSlots(themeOnlyManifest), []);
  assert.doesNotThrow(() => verifyPluginArtifacts(fixtureHome, themeOnlyManifest));
  assert.equal(validateManifest({ ...themeOnlyManifest, slots: [] }).valid, true);
  // Views alone do not add a tab either; an explicit slot still does.
  assert.deepEqual(normalizeManifestSlots({ name: 'v', displayName: 'V', entry: 'index.js', contributes }), []);
  assert.deepEqual(normalizeManifestSlots({ name: 'v', displayName: 'V', entry: 'index.js', slots: ['tab'], contributes }), ['tab']);
  // Plugins without contributions keep the legacy default.
  assert.deepEqual(normalizeManifestSlots({ name: 'old', displayName: 'Old', entry: 'index.js' }), ['tab']);
  assert.deepEqual(normalizeManifestSlots({ name: 'old', displayName: 'Old', entry: 'index.js', contributes: {} }), ['tab']);
});

test('the example plugins are accepted by the host', () => {
  const examplesDir = fileURLToPath(new URL('../../../../../examples/plugins/', import.meta.url));
  const names = fs.readdirSync(examplesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.ok(names.length >= 4);
  for (const name of names) {
    const manifest = JSON.parse(fs.readFileSync(path.join(examplesDir, name, 'manifest.json'), 'utf8'));
    assert.deepEqual(validateManifest(manifest), { valid: true }, name);
    assert.doesNotThrow(() => verifyPluginArtifacts(path.join(examplesDir, name), manifest), name);
    // Only the slots an example declares (desk-pet: overlay); never an implicit tab page.
    assert.deepEqual(normalizeManifestSlots(manifest), manifest.slots ?? [], `${name} should not get an implicit tab`);
  }
});

test('users can hide views and rebind or turn off plugin shortcuts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-plugin-contrib-'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    name: 'pomodoro', displayName: 'Pomodoro', version: '1.0.0', minPluginApi: 3, entry: 'index.js', contributes,
  }));
  fs.writeFileSync(path.join(dir, 'index.js'), 'export const views = {};\n');
  fs.mkdirSync(path.join(dir, 'locales'));
  fs.writeFileSync(path.join(dir, 'locales', 'en.json'), JSON.stringify({ strings: { timer: 'Timer' } }));
  fs.writeFileSync(path.join(dir, 'locales', 'ar.json'), JSON.stringify({ strings: { timer: 'مؤقت' } }));
  registerDevPlugin(dir);
  assert.ok(fs.existsSync(path.join(fixtureHome, '.claude-code-ui', 'plugins.json')), 'registry is not using the fixture HOME');

  const fresh = scanPlugins().find((plugin) => plugin.name === 'pomodoro');
  assert.ok(fresh);
  assert.deepEqual(fresh.locales.sort(), ['ar', 'en']);
  assert.deepEqual(fresh.hiddenViews, []);
  assert.deepEqual(fresh.keybindingOverrides, {});

  const saved = savePluginContributionPreferences('pomodoro', {
    hiddenViews: ['csv', 'csv', 'ghost'],
    keybindings: { start: 'Alt+Shift+S', stop: null },
  });
  assert.deepEqual(saved, { hiddenViews: ['csv'], keybindingOverrides: { start: 'alt+shift+s', stop: null } });
  const after = scanPlugins().find((plugin) => plugin.name === 'pomodoro');
  assert.deepEqual(after?.hiddenViews, ['csv']);
  assert.deepEqual(after?.keybindingOverrides, { start: 'alt+shift+s', stop: null });

  // Omitted fields are kept; an empty string restores the declared default.
  savePluginContributionPreferences('pomodoro', { keybindings: { start: '' } });
  assert.deepEqual(getPluginsConfig().pomodoro.hiddenViews, ['csv']);
  assert.deepEqual(scanPlugins().find((plugin) => plugin.name === 'pomodoro')?.keybindingOverrides, { stop: null });

  const rejects = (update: unknown, code: string) => assert.throws(
    () => savePluginContributionPreferences('pomodoro', update),
    (error: AppError) => error.code === code,
  );
  rejects({ keybindings: { ghost: 'mod+g' } }, 'INVALID_PLUGIN_CONTRIBUTIONS');
  rejects({ keybindings: { start: 'hyper+g' } }, 'INVALID_PLUGIN_SHORTCUT');
  rejects({ hiddenViews: 'csv' }, 'INVALID_PLUGIN_CONTRIBUTIONS');
  rejects([], 'INVALID_PLUGIN_CONTRIBUTIONS');
  assert.throws(() => savePluginContributionPreferences('nope', {}), (error: AppError) => error.code === 'PLUGIN_NOT_FOUND');
  fs.rmSync(dir, { recursive: true, force: true });
});
