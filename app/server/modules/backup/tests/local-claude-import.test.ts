import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import JSZip from 'jszip';
import { Header } from 'tar';

import { TAR_END_OF_ARCHIVE, encodeTarFileHeader, tarPadding } from '@/modules/backup/backup-archive.service.js';
import { BACKUP_CHUNK_BYTES, createBackupService } from '@/modules/backup/backup.service.js';
import type { BackupDatabaseSnapshot, BackupMergeSelection, BackupSessionRecord } from '@/shared/types.js';

function emptySnapshot(): BackupDatabaseSnapshot {
  return {
    version: 1,
    projects: [],
    sessions: [],
    preferences: [],
    drafts: [],
    scheduledMessages: [],
    scheduledTasks: [],
    providerModels: [],
    uploadedFiles: [],
    artefacts: [],
  };
}

function claudeFolder(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

async function createHarness(t: test.TestContext, options?: { existingHome?: string; knownSessions?: Set<string> }) {
  const root = options?.existingHome
    ? path.dirname(options.existingHome)
    : await mkdtemp(path.join(os.tmpdir(), 'cw-local-claude-'));
  if (!options?.existingHome) {
    t.after(() => rm(root, { recursive: true, force: true }));
  }
  const home = options?.existingHome ?? path.join(root, 'home');
  const claudeHome = path.join(home, '.claude');
  const claudewebHome = path.join(home, '.claudeweb');
  const uploadsDirectory = path.join(claudewebHome, 'backup-imports');
  await mkdir(claudeHome, { recursive: true });
  await mkdir(claudewebHome, { recursive: true });

  const knownSessions = options?.knownSessions ?? new Set<string>();
  const mergedSelections: Array<{ snapshot: BackupDatabaseSnapshot; selection: BackupMergeSelection }> = [];
  const reindexed: string[] = [];
  const announced: string[] = [];

  const service = createBackupService({
    homeDirectory: home,
    claudeHome,
    claudewebHome,
    uploadsDirectory,
    database: {
      exportSnapshot: () => emptySnapshot(),
      findKnownProviderSessionIds: (ids) => new Set(ids.filter((id) => knownSessions.has(id))),
      mergeSnapshot: (snapshot, selection) => {
        mergedSelections.push({ snapshot, selection });
        for (const sid of selection.restoredSessions.keys()) knownSessions.add(sid);
        return {
          projects: selection.projectPaths.size,
          sessions: selection.restoredSessions.size,
          preferences: 0,
          drafts: 0,
          scheduledMessages: 0,
          overdueScheduledMessages: 0,
          scheduledTasks: 0,
          providerModels: 0,
          uploadedFiles: 0,
          artefacts: 0,
        };
      },
      restoreSessionFlags: (_sessions: BackupSessionRecord[]) => undefined,
    },
    reindexTranscript: async (filePath) => { reindexed.push(filePath); },
    announceSessions: async (sessionIds) => { announced.push(...sessionIds); },
    freeBytes: async () => 50 * 1024 * 1024 * 1024,
    logger: { error: () => undefined },
  });

  return { root, home, claudeHome, claudewebHome, uploadsDirectory, service, knownSessions, mergedSelections, reindexed, announced };
}

async function waitUntilSettled(service: ReturnType<typeof createBackupService>, importId: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const status = service.getImport(1, importId);
    if (status.state !== 'reading' && status.state !== 'importing') return status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for backup import job');
}

async function uploadBuffer(
  service: ReturnType<typeof createBackupService>,
  data: Buffer,
  uploadKey?: string,
) {
  const created = await service.createImport(1, { size: data.length, uploadKey });
  const startIndex = created.received >= data.length
    ? Math.ceil(data.length / created.chunkSize)
    : Math.floor(created.received / created.chunkSize);
  for (let index = startIndex, offset = startIndex * created.chunkSize; offset < data.length; index += 1, offset += created.chunkSize) {
    await service.writeImportChunk(1, created.importId, index, data.subarray(offset, offset + created.chunkSize));
  }
  return created;
}

function tarFile(entryPath: string, content: string | Buffer): Buffer[] {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  return [encodeTarFileHeader(entryPath, body.length, new Date('2026-11-20T00:00:00Z')), body, tarPadding(body.length)];
}

function tarSymlink(entryPath: string, linkpath: string): Buffer[] {
  const header = new Header({ path: entryPath, type: 'SymbolicLink', linkpath, mode: 0o777, size: 0 });
  header.encode();
  return [Buffer.from(header.block as Buffer)];
}

test('Windows .claude.zip imports with smart Chat/existing/imported targets, rewrites cwd, merges memory idempotently, and skips credentials', async (t) => {
  const harness = await createHarness(t);

  // Existing server state: pre-existing repo folder, seeded CLAUDE.md, and existing project memory.
  const existingRepo = path.join(harness.home, 'ClaudeWeb');
  await mkdir(existingRepo, { recursive: true });
  await writeFile(
    path.join(harness.claudeHome, 'CLAUDE.md'),
    '<!-- claudeweb:environment -->\n## Where you are running\nLinux VPS\n<!-- /claudeweb:environment -->\n',
    'utf8',
  );
  const existingMemoryDir = path.join(harness.claudeHome, 'projects', claudeFolder(existingRepo), 'memory');
  await mkdir(existingMemoryDir, { recursive: true });
  await writeFile(path.join(existingMemoryDir, 'MEMORY.md'), '# Server Memory\nExisting server note.\n', 'utf8');
  await writeFile(path.join(existingMemoryDir, 'notes.md'), 'Server version of notes.\n', 'utf8');

  const zip = new JSZip();
  zip.file('.claude/projects/C--Users-lenovo/sess-home.jsonl', [
    JSON.stringify({ type: 'user', sessionId: 'sess-home', cwd: 'C:\\Users\\lenovo', message: { role: 'user', content: 'Hello from home' } }),
    JSON.stringify({ type: 'assistant', sessionId: 'sess-home', cwd: 'C:\\Users\\lenovo', message: { role: 'assistant', content: 'Hi! Mentioning "cwd":"C:\\\\keep-me"' } }),
  ].join('\n') + '\n');
  zip.file('.claude/projects/E--ClaudeWeb/sess-repo.jsonl',
    JSON.stringify({ type: 'user', sessionId: 'sess-repo', cwd: 'E:\\ClaudeWeb', message: { role: 'user', content: 'Fix bug' } }) + '\n');
  zip.file('.claude/projects/E--ClaudeWeb/memory/MEMORY.md', '# Local ClaudeWeb Memory\nPrefer TypeScript strict mode.\n');
  zip.file('.claude/projects/E--ClaudeWeb/memory/notes.md', 'Local version of notes.\n');
  zip.file('.claude/projects/D--side-app/sess-side.jsonl',
    JSON.stringify({ type: 'user', sessionId: 'sess-side', cwd: 'D:\\side-app', message: { role: 'user', content: 'Build side app' } }) + '\n');
  zip.file('.claude/history.jsonl', [
    JSON.stringify({ sessionId: 'sess-home', display: 'Home casual chat' }),
    JSON.stringify({ sessionId: 'sess-repo', display: 'ClaudeWeb bugfix' }),
    JSON.stringify({ sessionId: 'sess-side', display: 'Side app prototype' }),
  ].join('\n') + '\n');
  zip.file('.claude/CLAUDE.md', 'Always answer concisely in Chinese.');
  zip.file('.claude/skills/my-skill/SKILL.md', '# My Skill\n');
  // Non-whitelist sensitive / OS-specific / cache files that must be ignored safely.
  zip.file('.claude/.credentials.json', '{"token":"secret"}');
  zip.file('.claude/settings.json', '{"hooks":{"PreToolUse":[{"command":"powershell.exe evil"}]}}');
  zip.file('.claude/cache/blob.bin', 'cached-bytes');

  const archiveBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const uploadKey = 'v1-win-zip-1234567890';
  const created = await uploadBuffer(harness.service, archiveBuffer, uploadKey);
  harness.service.startPreview(1, created.importId, undefined);
  const previewStatus = await waitUntilSettled(harness.service, created.importId);

  assert.equal(previewStatus.state, 'ready');
  assert.equal(previewStatus.preview?.sourceKind, 'local-claude');
  assert.equal(previewStatus.preview?.ignoredFileCount, 3);

  const byId = new Map(previewStatus.preview!.projects.map((project) => [project.id, project]));
  assert.equal(byId.get('C--Users-lenovo')?.targetKind, 'chat');
  assert.equal(byId.get('C--Users-lenovo')?.defaultTargetPath, path.resolve(harness.home));
  assert.equal(byId.get('E--ClaudeWeb')?.targetKind, 'existing');
  assert.equal(byId.get('E--ClaudeWeb')?.defaultTargetPath, path.resolve(existingRepo));
  assert.equal(byId.get('E--ClaudeWeb')?.memoryCount, 2);
  assert.equal(byId.get('D--side-app')?.targetKind, 'imported');
  assert.equal(byId.get('D--side-app')?.defaultTargetPath, path.join(path.resolve(harness.home), 'imported', 'side-app'));
  assert.ok(byId.has('@claude-user'));

  await harness.service.startApply(1, created.importId, [...byId.keys()]);
  const done = await waitUntilSettled(harness.service, created.importId);
  assert.equal(done.state, 'done');
  assert.equal(done.result?.restoredSessions, 3);

  // Sensitive and OS-specific files were never written.
  await assert.rejects(readFile(path.join(harness.claudeHome, '.credentials.json')));
  await assert.rejects(readFile(path.join(harness.claudeHome, 'settings.json')));
  await assert.rejects(readFile(path.join(harness.claudeHome, 'cache', 'blob.bin')));

  // Transcripts were placed under target folders with top-level cwd rewritten, message text intact.
  const homeTranscript = await readFile(
    path.join(harness.claudeHome, 'projects', claudeFolder(path.resolve(harness.home)), 'sess-home.jsonl'),
    'utf8',
  );
  const homeRows = homeTranscript.trim().split('\n').map((line) => JSON.parse(line) as { cwd: string; message: { content: string } });
  assert.equal(homeRows[0].cwd, path.resolve(harness.home));
  assert.match(homeRows[1].message.content, /C:\\\\keep-me/);

  // New ~/imported/side-app directory was created automatically.
  const sideTargetDir = path.join(path.resolve(harness.home), 'imported', 'side-app');
  const sideTranscript = await readFile(
    path.join(harness.claudeHome, 'projects', claudeFolder(sideTargetDir), 'sess-side.jsonl'),
    'utf8',
  );
  assert.equal((JSON.parse(sideTranscript.trim()) as { cwd: string }).cwd, sideTargetDir);

  // Global CLAUDE.md kept ClaudeWeb environment block AND merged local content.
  const mergedGlobal = await readFile(path.join(harness.claudeHome, 'CLAUDE.md'), 'utf8');
  assert.match(mergedGlobal, /<!-- claudeweb:environment -->/);
  assert.match(mergedGlobal, /Always answer concisely in Chinese\./);

  // Existing project memory was merged/preserved without overwriting server files.
  const mergedProjMem = await readFile(path.join(existingMemoryDir, 'MEMORY.md'), 'utf8');
  assert.match(mergedProjMem, /Existing server note\./);
  assert.match(mergedProjMem, /Prefer TypeScript strict mode\./);
  assert.equal(await readFile(path.join(existingMemoryDir, 'notes.md'), 'utf8'), 'Server version of notes.\n');
  const memFiles = await readdir(existingMemoryDir);
  assert.equal(memFiles.filter((name) => /^notes-imported-[a-f0-9]{6}\.md$/.test(name)).length, 1);

  // Skill was restored and history.jsonl titles were passed into mergeSnapshot.
  assert.equal(await readFile(path.join(harness.claudeHome, 'skills', 'my-skill', 'SKILL.md'), 'utf8'), '# My Skill\n');
  const titleMap = new Map(harness.mergedSelections[0].snapshot.sessions.map((row) => [row.providerSessionId, row.customName]));
  assert.equal(titleMap.get('sess-home'), 'Home casual chat');
  assert.equal(titleMap.get('sess-repo'), 'ClaudeWeb bugfix');

  // Re-importing the exact same zip is 100% idempotent: 0 sessions re-imported, 0 duplicate memory blocks.
  const second = await uploadBuffer(harness.service, archiveBuffer, uploadKey);
  harness.service.startPreview(1, second.importId, undefined);
  const secondPreview = await waitUntilSettled(harness.service, second.importId);
  assert.equal(secondPreview.state, 'ready');
  await harness.service.startApply(1, second.importId, [...byId.keys()]);
  const secondDone = await waitUntilSettled(harness.service, second.importId);
  assert.equal(secondDone.state, 'done');
  assert.equal(secondDone.result?.restoredSessions, 0);
  assert.equal(secondDone.result?.skippedExistingSessions, 3);
  assert.equal(await readFile(path.join(harness.claudeHome, 'CLAUDE.md'), 'utf8'), mergedGlobal);
  assert.equal(await readFile(path.join(existingMemoryDir, 'MEMORY.md'), 'utf8'), mergedProjMem);
  assert.equal((await readdir(existingMemoryDir)).filter((name) => name.startsWith('notes-imported-')).length, 1);
});

test('local .claude .tar.gz skips symlinks safely and honors custom Chat target override', async (t) => {
  const harness = await createHarness(t);
  const tarGz = gzipSync(Buffer.concat([
    ...tarFile('.claude/projects/-Users-alice-demo/sess-mac.jsonl',
      JSON.stringify({ type: 'user', sessionId: 'sess-mac', cwd: '/Users/alice/demo', message: { role: 'user', content: 'hi' } }) + '\n'),
    ...tarFile('.claude/projects/-Users-alice-demo/memory/MEMORY.md', 'Mac demo memory\n'),
    ...tarSymlink('.claude/skills/escape', '/etc/passwd'),
    TAR_END_OF_ARCHIVE,
  ]));

  const created = await uploadBuffer(harness.service, tarGz, 'v1-mac-tgz-1234567890');
  harness.service.startPreview(1, created.importId, undefined);
  const preview = await waitUntilSettled(harness.service, created.importId);
  assert.equal(preview.state, 'ready');
  assert.equal(preview.preview?.sourceKind, 'local-claude');
  assert.equal(preview.preview?.ignoredFileCount, 1);

  // User overrides destination to Chat (homeDirectory).
  await harness.service.startApply(1, created.importId, ['-Users-alice-demo'], {
    '-Users-alice-demo': path.resolve(harness.home),
  });
  const done = await waitUntilSettled(harness.service, created.importId);
  assert.equal(done.state, 'done');
  assert.equal(done.result?.restoredSessions, 1);

  const chatTranscript = await readFile(
    path.join(harness.claudeHome, 'projects', claudeFolder(path.resolve(harness.home)), 'sess-mac.jsonl'),
    'utf8',
  );
  assert.equal((JSON.parse(chatTranscript.trim()) as { cwd: string }).cwd, path.resolve(harness.home));
  const chatMemory = await readFile(
    path.join(harness.claudeHome, 'projects', claudeFolder(path.resolve(harness.home)), 'memory', 'MEMORY.md'),
    'utf8',
  );
  assert.match(chatMemory, /Mac demo memory/);
});

test('large chunked upload resumes from the last complete chunk across a server restart', async (t) => {
  const harness = await createHarness(t);

  // Build an uncompressed ZIP larger than one 8 MiB chunk so it spans 2 chunks.
  const zip = new JSZip();
  const largePayload = 'a'.repeat(BACKUP_CHUNK_BYTES + 128 * 1024);
  zip.file('.claude/projects/C--Users-lenovo/sess-big.jsonl',
    JSON.stringify({ type: 'user', sessionId: 'sess-big', cwd: 'C:\\Users\\lenovo', message: { role: 'user', content: largePayload } }) + '\n');
  const archiveBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  assert.ok(archiveBuffer.length > BACKUP_CHUNK_BYTES);

  const uploadKey = 'v1-resumable-big-12345';
  const first = await harness.service.createImport(1, { size: archiveBuffer.length, uploadKey });
  assert.equal(first.resumed, false);
  // Upload ONLY chunk 0, then simulate a full server restart with a fresh BackupService instance.
  await harness.service.writeImportChunk(1, first.importId, 0, archiveBuffer.subarray(0, BACKUP_CHUNK_BYTES));

  const restarted = await createHarness(t, { existingHome: harness.home, knownSessions: harness.knownSessions });
  const resumed = await restarted.service.createImport(1, { size: archiveBuffer.length, uploadKey });
  assert.equal(resumed.importId, first.importId);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.received, BACKUP_CHUNK_BYTES);

  // Upload ONLY the remaining chunk 1 and finish importing.
  await restarted.service.writeImportChunk(1, resumed.importId, 1, archiveBuffer.subarray(BACKUP_CHUNK_BYTES));
  restarted.service.startPreview(1, resumed.importId, undefined);
  const preview = await waitUntilSettled(restarted.service, resumed.importId);
  assert.equal(preview.state, 'ready');
  await restarted.service.startApply(1, resumed.importId, ['C--Users-lenovo']);
  const done = await waitUntilSettled(restarted.service, resumed.importId);
  assert.equal(done.state, 'done');
  assert.equal(done.result?.restoredSessions, 1);
});

test('when an import fails partway through, already-written sessions are indexed, archive stays retryable, and retry skips them', async (t) => {
  const harness = await createHarness(t);

  // Build a zip with 2 sessions where entry 2's deflate payload is corrupted mid-archive.
  // Preview only reads the head of entry 2 (which starts clean) — or fails only when reading all of entry 2 on apply:
  // Put a clean >300 KB deflate payload in entry 2 and corrupt its final compressed bytes!
  const zip = new JSZip();
  zip.file('.claude/projects/C--Users-lenovo/sess-1.jsonl',
    JSON.stringify({ type: 'user', sessionId: 'sess-1', cwd: 'C:\\Users\\lenovo', message: { role: 'user', content: 'first session' } }) + '\n');
  const bigBody = Array.from({ length: 4000 }, (_, i) => `line-${i}-${(i * 7919) % 100000}`).join(' ');
  zip.file('.claude/projects/C--Users-lenovo/sess-2.jsonl',
    JSON.stringify({ type: 'user', sessionId: 'sess-2', cwd: 'C:\\Users\\lenovo', message: { role: 'user', content: bigBody } }) + '\n');

  const goodArchive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

  // First simulate a mid-import failure by failing after entry 1 writes (corrupting entry 2 in-place on disk right after preview!).
  const uploadKey = 'v1-partial-fail-123456';
  const created = await uploadBuffer(harness.service, goodArchive, uploadKey);
  harness.service.startPreview(1, created.importId, undefined);
  const preview = await waitUntilSettled(harness.service, created.importId);
  assert.equal(preview.state, 'ready');

  // Corrupt the middle of sess-2's compressed stream inside the uploaded file right before apply so sess-1 succeeds and sess-2 fails.
  const uploadPath = path.join(harness.uploadsDirectory, `${created.importId}.upload`);
  const raw = Buffer.from(await readFile(uploadPath));
  const secondLocalHeader = raw.indexOf(Buffer.from('sess-2.jsonl'), 0);
  assert.ok(secondLocalHeader > 0);
  const corruptAt = secondLocalHeader + 100;
  raw[corruptAt] ^= 0xff;
  raw[corruptAt + 1] ^= 0xff;
  raw[corruptAt + 2] ^= 0xff;
  await writeFile(uploadPath, raw);

  await harness.service.startApply(1, created.importId, ['C--Users-lenovo']);
  const failed = await waitUntilSettled(harness.service, created.importId);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.canRetry, true);
  assert.equal(failed.partialResult?.restoredSessions, 1);
  assert.equal(harness.knownSessions.has('sess-1'), true);
  assert.equal(harness.knownSessions.has('sess-2'), false);
  // Uploaded file is still preserved on disk for retry!
  await readFile(uploadPath);

  // Now replace with the intact archive (simulating retry after fixing transient error) and call startPreview directly:
  await writeFile(uploadPath, goodArchive);
  harness.service.startPreview(1, created.importId, undefined);
  const retryPreview = await waitUntilSettled(harness.service, created.importId);
  assert.equal(retryPreview.state, 'ready');
  const proj = retryPreview.preview!.projects.find((item) => item.id === 'C--Users-lenovo');
  assert.equal(proj?.sessionCount, 2);
  assert.equal(proj?.existingSessionCount, 1);

  await harness.service.startApply(1, created.importId, ['C--Users-lenovo']);
  const finished = await waitUntilSettled(harness.service, created.importId);
  assert.equal(finished.state, 'done');
  assert.equal(finished.result?.restoredSessions, 1);
  assert.equal(finished.result?.skippedExistingSessions, 1);
  assert.equal(harness.knownSessions.has('sess-2'), true);
});

test('ZIP security checks refuse Zip Slip traversal, non-Claude zips, and unsafe target paths', async (t) => {
  const harness = await createHarness(t);

  // 1. Zip Slip entry inside a local .claude zip.
  const slipZip = new JSZip();
  slipZip.file('.claude/CLAUDE.md', 'ok');
  slipZip.file('.claude/projects/../../evil.txt', 'bad');
  const slipBuf = await slipZip.generateAsync({ type: 'nodebuffer' });
  const slip = await uploadBuffer(harness.service, slipBuf);
  harness.service.startPreview(1, slip.importId, undefined);
  const slipStatus = await waitUntilSettled(harness.service, slip.importId);
  assert.equal(slipStatus.state, 'failed');
  assert.equal(slipStatus.error?.code, 'BACKUP_UNSAFE_ENTRY');

  // 2. Unrelated zip with no .claude structure.
  const otherZip = new JSZip();
  otherZip.file('readme.txt', 'not claude');
  const otherBuf = await otherZip.generateAsync({ type: 'nodebuffer' });
  const other = await uploadBuffer(harness.service, otherBuf);
  harness.service.startPreview(1, other.importId, undefined);
  const otherStatus = await waitUntilSettled(harness.service, other.importId);
  assert.equal(otherStatus.state, 'failed');
  assert.equal(otherStatus.error?.code, 'BACKUP_FORMAT_UNKNOWN');

  // 3. Target path escaping homeDirectory or targeting hidden folder is refused.
  const validZip = new JSZip();
  validZip.file('.claude/projects/E--app/s1.jsonl',
    JSON.stringify({ type: 'user', sessionId: 's1', cwd: 'E:\\app', message: { role: 'user', content: 'hi' } }) + '\n');
  const validBuf = await validZip.generateAsync({ type: 'nodebuffer' });
  const valid = await uploadBuffer(harness.service, validBuf);
  harness.service.startPreview(1, valid.importId, undefined);
  const validPreview = await waitUntilSettled(harness.service, valid.importId);
  assert.equal(validPreview.state, 'ready');
  await assert.rejects(
    harness.service.startApply(1, valid.importId, ['E--app'], { 'E--app': path.join(harness.home, '.ssh') }),
    { code: 'BACKUP_SELECTION_INVALID' },
  );
  await assert.rejects(
    harness.service.startApply(1, valid.importId, ['E--app'], { 'E--app': path.resolve(harness.root, 'outside') }),
    { code: 'BACKUP_SELECTION_INVALID' },
  );
});

test('scratch workspaces and temp folders default to Chat without creating ~/imported folders', async (t) => {
  const harness = await createHarness(t);

  const zip = new JSZip();
  zip.file('.claude/projects/C--Users-lenovo-scratch-2026-10-04-2c1242/s-scratch-win.jsonl',
    JSON.stringify({ type: 'user', sessionId: 's-scratch-win', cwd: 'C:\\Users\\lenovo\\scratch-2026-10-04-2c1242', message: { role: 'user', content: 'PCA' } }) + '\n');
  zip.file('.claude/projects/C--Users-lenovo-AppData-Local-Temp-run1/s-win-temp.jsonl',
    JSON.stringify({ type: 'user', sessionId: 's-win-temp', cwd: 'C:\\Users\\lenovo\\AppData\\Local\\Temp\\run1', message: { role: 'user', content: 'temp' } }) + '\n');
  zip.file('.claude/projects/C--Users-lenovo-AppData-Roaming-Claude-local/s-claude-appdata.jsonl',
    JSON.stringify({ type: 'user', sessionId: 's-claude-appdata', cwd: 'C:\\Users\\lenovo\\AppData\\Roaming\\Claude\\local-agent-mode-sessions\\abc', message: { role: 'user', content: 'cowork' } }) + '\n');
  zip.file('.claude/projects/-var-folders-ab-cd-T-scratch-2026-10-12-83e344/s-mac-tmp.jsonl',
    JSON.stringify({ type: 'user', sessionId: 's-mac-tmp', cwd: '/var/folders/ab/cd/T/scratch-2026-10-12-83e344', message: { role: 'user', content: 'mac scratch' } }) + '\n');
  zip.file('.claude/projects/C--Users-lenovo-Documents-real-repo/s-real-repo.jsonl',
    JSON.stringify({ type: 'user', sessionId: 's-real-repo', cwd: 'C:\\Users\\lenovo\\Documents\\real-repo', message: { role: 'user', content: 'real code' } }) + '\n');

  const archiveBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const created = await uploadBuffer(harness.service, archiveBuffer, 'v1-scratch-chat-123456');
  harness.service.startPreview(1, created.importId, undefined);
  const preview = await waitUntilSettled(harness.service, created.importId);
  assert.equal(preview.state, 'ready');

  const byId = new Map(preview.preview!.projects.map((project) => [project.id, project]));
  assert.equal(byId.get('C--Users-lenovo-scratch-2026-10-04-2c1242')?.targetKind, 'chat');
  assert.equal(byId.get('C--Users-lenovo-AppData-Local-Temp-run1')?.targetKind, 'chat');
  assert.equal(byId.get('C--Users-lenovo-AppData-Roaming-Claude-local')?.targetKind, 'chat');
  assert.equal(byId.get('-var-folders-ab-cd-T-scratch-2026-10-12-83e344')?.targetKind, 'chat');
  // A real repo under Documents stays an imported code project.
  assert.equal(byId.get('C--Users-lenovo-Documents-real-repo')?.targetKind, 'imported');
  assert.equal(
    byId.get('C--Users-lenovo-Documents-real-repo')?.defaultTargetPath,
    path.join(path.resolve(harness.home), 'imported', 'real-repo'),
  );

  await harness.service.startApply(1, created.importId, [...byId.keys()]);
  const done = await waitUntilSettled(harness.service, created.importId);
  assert.equal(done.state, 'done');
  assert.equal(done.result?.restoredSessions, 5);

  // Only `real-repo` was created under `~/imported`; none of the scratch/temp folders became projects.
  const importedEntries = await readdir(path.join(harness.home, 'imported'));
  assert.deepEqual(importedEntries, ['real-repo']);
});

test('local import deduplicates mismatched internal sessionId, keeps fuller duplicate transcript, and skips top-level agent-*.jsonl', async (t) => {
  const harness = await createHarness(t);

  const zip = new JSZip();
  // Smaller earlier transcript + larger resumed transcript sharing internal `sessionId: "orig-pca-id"`.
  zip.file('.claude/projects/C--Users-lenovo-scratch-2026-10-04-2c1242/orig-pca-id.jsonl',
    JSON.stringify({ type: 'user', sessionId: 'orig-pca-id', cwd: 'C:\\Users\\lenovo\\scratch-2026-10-04-2c1242', message: { role: 'user', content: 'short' } }) + '\n');
  zip.file('.claude/projects/C--Users-lenovo-scratch-2026-10-04-2c1242/resumed-pca-id.jsonl', [
    JSON.stringify({ type: 'user', sessionId: 'orig-pca-id', cwd: 'C:\\Users\\lenovo\\scratch-2026-10-04-2c1242', message: { role: 'user', content: 'full conversation turn 1' } }),
    JSON.stringify({ type: 'assistant', sessionId: 'orig-pca-id', cwd: 'C:\\Users\\lenovo\\scratch-2026-10-04-2c1242', message: { role: 'assistant', content: 'detailed PCA answer' } }),
  ].join('\n') + '\n');
  // Legacy top-level subagent file must not be counted or indexed as a standalone session.
  zip.file('.claude/projects/C--Users-lenovo-scratch-2026-10-04-2c1242/agent-sub999.jsonl',
    JSON.stringify({ isSidechain: true, sessionId: 'orig-pca-id', cwd: 'C:\\Users\\lenovo\\scratch-2026-10-04-2c1242', message: { role: 'assistant', content: 'subagent trace' } }) + '\n');
  zip.file('.claude/history.jsonl',
    JSON.stringify({ sessionId: 'resumed-pca-id', display: 'PCA 和线性分类学习' }) + '\n');

  const archiveBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const created = await uploadBuffer(harness.service, archiveBuffer, 'v1-dedupe-pca-1234567');
  harness.service.startPreview(1, created.importId, undefined);
  const preview = await waitUntilSettled(harness.service, created.importId);
  assert.equal(preview.state, 'ready');

  const folderPreview = preview.preview!.projects.find((project) => project.id === 'C--Users-lenovo-scratch-2026-10-04-2c1242');
  assert.equal(folderPreview?.sessionCount, 1, 'duplicate sessionId and agent-*.jsonl must not inflate session count');
  assert.equal(folderPreview?.targetKind, 'chat');

  await harness.service.startApply(1, created.importId, ['C--Users-lenovo-scratch-2026-10-04-2c1242']);
  const done = await waitUntilSettled(harness.service, created.importId);
  assert.equal(done.state, 'done');
  assert.equal(done.result?.restoredSessions, 1);

  // Only the canonical internal sessionId is passed to mergeSnapshot and reindexed once.
  assert.equal(harness.reindexed.length, 1);
  assert.match(harness.reindexed[0], /resumed-pca-id\.jsonl$/);
  assert.deepEqual(harness.announced, ['orig-pca-id']);
  assert.deepEqual(
    harness.mergedSelections[0].snapshot.sessions.map((row) => ({
      sessionId: row.sessionId,
      providerSessionId: row.providerSessionId,
      customName: row.customName,
    })),
    [{ sessionId: 'orig-pca-id', providerSessionId: 'orig-pca-id', customName: 'PCA 和线性分类学习' }],
  );

  // Re-importing the exact same archive skips the already-known canonical session cleanly.
  const second = await uploadBuffer(harness.service, archiveBuffer, 'v1-dedupe-pca-1234567');
  harness.service.startPreview(1, second.importId, undefined);
  const secondPreview = await waitUntilSettled(harness.service, second.importId);
  assert.equal(secondPreview.state, 'ready');
  const secondFolder = secondPreview.preview!.projects.find((project) => project.id === 'C--Users-lenovo-scratch-2026-10-04-2c1242');
  assert.equal(secondFolder?.sessionCount, 1);
  assert.equal(secondFolder?.existingSessionCount, 1);
});
