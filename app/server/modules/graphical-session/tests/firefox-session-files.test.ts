import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { clearFirefoxSessionFiles } from '@/modules/graphical-session/firefox-session-files.js';

test('a fresh Firefox launch discards all tab recovery snapshots and leaves the profile data', (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'claudeweb-firefox-profile-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const backupDirectory = path.join(profile, 'sessionstore-backups');
  fs.mkdirSync(backupDirectory);
  const removed = [
    'sessionstore.jsonlz4', 'sessionstore.js', 'sessionstore-backups/previous.jsonlz4',
    'sessionstore-backups/recovery.jsonlz4', 'sessionstore-backups/recovery.baklz4',
    'sessionstore-backups/upgrade.jsonlz4-20260921121718', 'sessionstore-backups/previous.js',
    'sessionstore-backups/recovery.js', 'sessionstore-backups/recovery.bak',
    'sessionstore-backups/upgrade.js-20260921121718',
  ];
  const retained = ['cookies.sqlite', 'places.sqlite', 'prefs.js', 'logins.json', 'sessionstore-backups/readme'];
  for (const name of [...removed, ...retained]) {
    fs.writeFileSync(path.join(profile, name), name);
  }
  clearFirefoxSessionFiles(profile);
  clearFirefoxSessionFiles(profile);
  for (const name of removed) assert.equal(fs.existsSync(path.join(profile, name)), false, name);
  for (const name of retained) assert.equal(fs.readFileSync(path.join(profile, name), 'utf8'), name);
});

test('Firefox tab snapshot cleanup does not visit backups redirected outside the profile', (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'claudeweb-firefox-linked-profile-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const profile = path.join(workspace, 'firefox');
  const outside = path.join(workspace, 'other');
  fs.mkdirSync(profile);
  fs.mkdirSync(outside);
  const snapshot = path.join(outside, 'previous.jsonlz4');
  fs.writeFileSync(snapshot, 'keep');
  fs.symlinkSync(outside, path.join(profile, 'sessionstore-backups'), 'junction');

  assert.throws(() => clearFirefoxSessionFiles(profile), /must be in the profile directory/);
  assert.equal(fs.readFileSync(snapshot, 'utf8'), 'keep');
});
