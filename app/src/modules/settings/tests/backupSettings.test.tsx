import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import type { BackupImportStatus } from '@/shared/types';

const mocks = vi.hoisted(() => ({
  prepareExport: vi.fn(),
  projectFolders: vi.fn(),
  pluginInstall: vi.fn(),
  pluginToggle: vi.fn(),
  createImport: vi.fn(),
  uploadChunk: vi.fn(),
  status: vi.fn(),
  preview: vi.fn(),
  apply: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('@/shared/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: {
    backup: {
      ...mocks,
      downloadUrl: (downloadId: string) => `/api/backup-download/${downloadId}`,
    },
    plugins: { install: mocks.pluginInstall, toggle: mocks.pluginToggle },
    // Changing the language saves it as a preference.
    user: { savePreferences: vi.fn(async () => new Response('{}')) },
  },
}));
const { default: BackupSettingsTab } = await import('@/modules/settings/tabs/backup-settings/BackupSettingsTab');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function importStatus(overrides: Partial<BackupImportStatus>): BackupImportStatus {
  return {
    importId: 'imp-1', state: 'reading', size: 10, received: 10, encrypted: null,
    error: null, progress: null, preview: null, result: null, ...overrides,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.clearAllMocks();
  mocks.cancel.mockResolvedValue(json({ cancelled: true }));
  mocks.projectFolders.mockResolvedValue(json([
    { path: '/home/claudeweb/app', name: 'app' },
    { path: '/home/claudeweb/site', name: 'site' },
  ]));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('export checks the password locally, then starts a one-time download', async () => {
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(`${this.getAttribute('href')} ${this.download}`);
  });
  mocks.prepareExport.mockResolvedValue(json({ downloadId: 'dl-1', fileName: 'claude-backup-2026-11-14.tar.gz.enc' }));
  render(<BackupSettingsTab />);

  fireEvent.click(screen.getByRole('switch', { name: 'Protect with a password' }));
  fireEvent.change(screen.getByLabelText('Password (at least 8 characters)'), { target: { value: 'long password' } });
  fireEvent.change(screen.getByLabelText('Repeat the password'), { target: { value: 'other password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Export all conversations' }));
  expect(await screen.findByText('The two passwords do not match.')).toBeTruthy();
  expect(mocks.prepareExport).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Repeat the password'), { target: { value: 'long password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Export all conversations' }));
  expect(await screen.findByText(/Downloading claude-backup-2026-11-14\.tar\.gz\.enc/)).toBeTruthy();
  expect(mocks.prepareExport).toHaveBeenCalledWith('long password', undefined);
  expect(clicked).toEqual(['/api/backup-download/dl-1 claude-backup-2026-11-14.tar.gz.enc']);
  // The password fields are cleared once the download has started.
  expect((screen.getByLabelText('Password (at least 8 characters)') as HTMLInputElement).value).toBe('');
});

test('export can include chosen project folders', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  mocks.prepareExport.mockResolvedValue(json({ downloadId: 'dl-2', fileName: 'claude-backup-2026-11-14.tar.gz' }));
  render(<BackupSettingsTab />);
  await waitFor(() => expect(mocks.projectFolders).toHaveBeenCalled());

  fireEvent.click(screen.getByRole('switch', { name: 'Include project folders' }));
  expect(await screen.findByText('/home/claudeweb/site')).toBeTruthy();
  expect(screen.getByText('2 folders chosen')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('checkbox')[1]);
  expect(screen.getByText('1 folder chosen')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Export all conversations' }));
  await waitFor(() => expect(mocks.prepareExport).toHaveBeenCalledWith(undefined, ['/home/claudeweb/app']));
});

test('import uploads in pieces, asks for the password, previews and imports the chosen projects', async () => {
  mocks.createImport.mockResolvedValue(json({ importId: 'imp-1', chunkSize: 4 }));
  mocks.uploadChunk.mockResolvedValue(json({ received: 4 }));
  mocks.preview
    .mockResolvedValueOnce(json(importStatus({
      state: 'password', encrypted: true, error: { code: 'BACKUP_PASSWORD_REQUIRED', message: '' },
    })))
    .mockResolvedValueOnce(json(importStatus({
      state: 'ready',
      encrypted: true,
      preview: {
        createdAt: '2026-11-01T00:00:00.000Z',
        sourceHome: '/home/wdguest',
        relocation: { from: '/home/wdguest', to: '/home/claudeweb' },
        encrypted: true,
        sharedNewBytes: 1024,
        freeBytes: 10 * 1024 * 1024 * 1024,
        projects: [
          { id: '-home-wdguest-app', name: 'app', path: '/home/claudeweb/app', pathExists: false, sessionCount: 3, existingSessionCount: 1, newBytes: 6144, fileCount: 4, fileBytes: 4096 },
          { id: '-srv-site', name: 'site', path: '/srv/site', pathExists: false, sessionCount: 1, existingSessionCount: 0, newBytes: 512, fileCount: 0, fileBytes: 0 },
        ],
      },
    })));
  mocks.apply.mockResolvedValue(json(importStatus({ state: 'importing', progress: { processedBytes: 2, totalBytes: 10 } })));
  mocks.status.mockResolvedValue(json(importStatus({
    state: 'done',
    result: { restoredSessions: 2, skippedExistingSessions: 1, restoredFiles: 5, skippedExistingFiles: 1 },
  })));

  const { container } = render(<BackupSettingsTab />);
  const file = new File(['0123456789'], 'claude-backup-2026-11-01.tar.gz.enc');
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });

  expect(await screen.findByText('This backup is protected with a password')).toBeTruthy();
  expect(mocks.createImport).toHaveBeenCalledWith(10, expect.stringMatching(/^v1-10-/));
  expect(mocks.uploadChunk.mock.calls.map((call) => [call[0], call[1], (call[2] as Blob).size])).toEqual([
    ['imp-1', 0, 4], ['imp-1', 1, 4], ['imp-1', 2, 2],
  ]);

  fireEvent.change(screen.getByLabelText('Backup password'), { target: { value: 'secret pass' } });
  fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
  expect(await screen.findByText('/home/claudeweb/app')).toBeTruthy();
  expect(mocks.preview).toHaveBeenLastCalledWith('imp-1', 'secret pass');
  expect(screen.getByText('2 conversations to import · 1 already here, skipped')).toBeTruthy();
  expect(screen.getByText(/home folder is \/home\/wdguest\. Paths under it are restored under \/home\/claudeweb/)).toBeTruthy();
  expect(screen.getByText('4 project files to restore (4.0 KB)')).toBeTruthy();
  // Only the project whose folder is neither here nor in the backup is warned about.
  expect(screen.getAllByText(/This folder does not exist on this server/)).toHaveLength(1);

  fireEvent.click(screen.getAllByRole('checkbox')[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 project' }));
  expect(mocks.apply).toHaveBeenCalledWith('imp-1', ['-home-wdguest-app']);
  expect(await screen.findByText('Importing…')).toBeTruthy();
  await waitFor(() => expect(screen.getByText('Imported 2 conversations.')).toBeTruthy(), { timeout: 3000 });
  expect(screen.getByText('Skipped 1 conversation that was already here.')).toBeTruthy();
});

test('after an import, plugins from the backup that are missing here can be installed again', async () => {
  mocks.createImport.mockResolvedValue(json({ importId: 'imp-1', chunkSize: 1024 }));
  mocks.uploadChunk.mockResolvedValue(json({ received: 3 }));
  mocks.preview.mockResolvedValue(json(importStatus({ state: 'reading' })));
  mocks.status.mockResolvedValue(json(importStatus({
    state: 'done',
    result: { restoredSessions: 1, skippedExistingSessions: 0, restoredFiles: 1, skippedExistingFiles: 0 },
    preview: {
      createdAt: null, sourceHome: '/home/claudeweb', relocation: null, encrypted: false, sharedNewBytes: 0, freeBytes: 1e9, projects: [],
      plugins: [
        { name: 'notes', displayName: 'Notes', repoUrl: 'https://github.com/example/notes', enabled: false, installed: false },
        { name: 'shared', displayName: 'Shared', repoUrl: 'https://github.com/example/shared', enabled: true, installed: true },
      ],
    },
  })));
  mocks.pluginInstall.mockResolvedValue(json({ success: true }));
  mocks.pluginToggle.mockResolvedValue(json({ success: true }));
  const { container } = render(<BackupSettingsTab />);
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(['abc'], 'claude-backup.tar.gz')] } });
  });
  await waitFor(() => expect(screen.getByText('Plugins from the backup')).toBeTruthy(), { timeout: 3000 });
  expect(screen.queryByText('Shared')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  expect(await screen.findByText('Installed')).toBeTruthy();
  expect(mocks.pluginInstall).toHaveBeenCalledWith('https://github.com/example/notes');
  expect(mocks.pluginToggle).toHaveBeenCalledWith('notes', false);
});

test('a refused archive explains why and lets the user choose again', async () => {
  mocks.createImport.mockResolvedValue(json({ importId: 'imp-1', chunkSize: 1024 }));
  mocks.uploadChunk.mockResolvedValue(json({ received: 3 }));
  mocks.preview.mockResolvedValue(json(importStatus({ state: 'reading' })));
  mocks.status.mockResolvedValue(json(importStatus({
    state: 'failed', error: { code: 'BACKUP_UNSAFE_ENTRY', message: 'unsafe' },
  })));
  const { container } = render(<BackupSettingsTab />);
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['abc'], 'evil.tar.gz')] },
    });
  });
  await waitFor(() => expect(screen.getByText(/cannot be restored safely, so nothing was imported/)).toBeTruthy(), { timeout: 3000 });
  fireEvent.click(screen.getByRole('button', { name: 'Choose a file again' }));
  expect(mocks.cancel).toHaveBeenCalledWith('imp-1');
  expect(screen.getByText('Drop the backup file here, or click to choose it')).toBeTruthy();
});

test('a full disk is reported before anything is uploaded', async () => {
  mocks.createImport.mockResolvedValue(json({ success: false, error: { code: 'BACKUP_DISK_FULL', message: 'full' } }, 507));
  const { container } = render(<BackupSettingsTab />);
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['abc'], 'claude-backup.tar.gz')] },
    });
  });
  expect(await screen.findByText('There is not enough free disk space on this server.')).toBeTruthy();
  expect(mocks.uploadChunk).not.toHaveBeenCalled();
});

test('local .claude preview lets the user choose Chat or project targets and passes projectTargets on apply', async () => {
  mocks.createImport.mockResolvedValue(json({ importId: 'imp-local', chunkSize: 1024, received: 0, resumed: false }));
  mocks.uploadChunk.mockResolvedValue(json({ received: 4 }));
  mocks.preview.mockResolvedValue(json(importStatus({
    importId: 'imp-local',
    state: 'ready',
    encrypted: false,
    preview: {
      sourceKind: 'local-claude',
      createdAt: null,
      sourceHome: null,
      relocation: null,
      encrypted: false,
      ignoredFileCount: 12,
      availableTargets: [
        { path: '/home/claudeweb', name: 'Chat', kind: 'chat' },
        { path: '/home/claudeweb/ClaudeWeb', name: 'ClaudeWeb', kind: 'project' },
      ],
      sharedNewBytes: 0,
      freeBytes: 10 * 1024 * 1024 * 1024,
      projects: [
        {
          id: 'E--my-app',
          name: 'my-app',
          sourcePath: 'E:\\my-app',
          path: '/home/claudeweb/imported/my-app',
          defaultTargetPath: '/home/claudeweb/imported/my-app',
          targetKind: 'imported',
          pathExists: false,
          sessionCount: 4,
          existingSessionCount: 1,
          memoryCount: 2,
          newBytes: 4096,
          fileCount: 0,
          fileBytes: 0,
        },
        {
          id: '@claude-user',
          name: 'Claude user settings',
          path: null,
          pathExists: true,
          sessionCount: 0,
          existingSessionCount: 0,
          newBytes: 128,
          fileCount: 1,
          fileBytes: 128,
        },
      ],
    },
  })));
  mocks.apply.mockResolvedValue(json(importStatus({
    importId: 'imp-local',
    state: 'done',
    result: { restoredSessions: 3, skippedExistingSessions: 1, restoredFiles: 6, skippedExistingFiles: 0 },
  })));

  const { container } = render(<BackupSettingsTab />);
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['PK\x03\x04'], '.claude.zip')] },
    });
  });

  expect(await screen.findByText('Detected local Claude Code (.claude) folder')).toBeTruthy();
  expect(screen.getByText(/Automatically ignored 12 cache/)).toBeTruthy();
  expect(screen.getByText('From: E:\\my-app')).toBeTruthy();
  expect(screen.getByText(/2 memory files/)).toBeTruthy();
  expect(screen.getByText('Folder will be created automatically on import.')).toBeTruthy();

  // Switch all projects to Chat with the quick button.
  fireEvent.click(screen.getByRole('button', { name: 'Import all into Chat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Import 2 projects' }));

  await waitFor(() => expect(mocks.apply).toHaveBeenCalledWith(
    'imp-local',
    ['E--my-app', '@claude-user'],
    { 'E--my-app': '/home/claudeweb' },
  ));
});

test('resumed uploads skip already-received chunks and failed partial imports offer one-click resume', async () => {
  mocks.createImport.mockResolvedValue(json({ importId: 'imp-resume', chunkSize: 4, received: 4, resumed: true }));
  mocks.uploadChunk.mockResolvedValue(json({ received: 10 }));
  mocks.preview
    .mockResolvedValueOnce(json(importStatus({
      importId: 'imp-resume',
      state: 'failed',
      size: 10,
      received: 10,
      canRetry: true,
      error: { code: 'BACKUP_DISK_FULL', message: 'disk full' },
      partialResult: { restoredSessions: 5, skippedExistingSessions: 0, restoredFiles: 12, skippedExistingFiles: 0 },
    })))
    .mockResolvedValueOnce(json(importStatus({
      importId: 'imp-resume',
      state: 'ready',
      size: 10,
      received: 10,
      preview: {
        sourceKind: 'local-claude',
        createdAt: null,
        sourceHome: null,
        relocation: null,
        encrypted: false,
        sharedNewBytes: 0,
        freeBytes: 10 * 1024 * 1024 * 1024,
        projects: [],
      },
    })));

  const { container } = render(<BackupSettingsTab />);
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['0123456789'], '.claude.zip')] },
    });
  });

  expect(await screen.findByText(/Before the interruption, 5 conversation\(s\) and 12 file\(s\) were safely saved/)).toBeTruthy();

  // Chunk 0 (bytes 0..3) was already on the server, so only chunks 1 and 2 were uploaded.
  expect(mocks.uploadChunk.mock.calls.map((call) => [call[0], call[1], (call[2] as Blob).size])).toEqual([
    ['imp-resume', 1, 4],
    ['imp-resume', 2, 2],
  ]);

  fireEvent.click(screen.getByRole('button', { name: 'Resume import' }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('Detected local Claude Code (.claude) folder')).toBeTruthy();
});
