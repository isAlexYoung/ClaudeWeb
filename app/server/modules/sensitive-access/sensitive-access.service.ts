import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, relative, resolve, posix as path } from 'node:path';

import { getDatabasePath, uploadedFilesDb, userPreferencesDb } from '@/modules/database/index.js';
import { getGlobalImageAssetsDir, normalizeAttachmentDescriptors } from '@/shared/image-attachments.js';

/**
 * The one list of the user's sensitive information on this server, and the
 * check Claude's tool calls go through before they run (the Claude runtime's
 * PreToolUse hook). A call that would read or send one of these asks the user
 * first. The check only sees what a tool call names: a program the user or
 * Claude starts may still read these files, as they belong to the same user.
 */

/** What a match is about; the page words each kind. */
export type SensitiveKind = 'claudeCredentials' | 'browserData' | 'claudewebData' | 'claudewebSettings' | 'signingKey';

/** Reads the authenticated user's saved opt-in for Claude's interactive privacy check. */
export function skipsSensitiveAccessConfirmation(userId: string | number | null | undefined): boolean {
  const id = Number(userId);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  try {
    return userPreferencesDb.getPreferences(id).skipSensitiveAccessConfirmation === true;
  } catch {
    // If preferences are unavailable, keep asking for confirmation.
    return false;
  }
}

type Entry = {
  kind: SensitiveKind;
  /** Files or folders; anything inside a folder counts. */
  paths: string[];
  /** Fragments that name them in a command line or a search pattern. */
  names: string[];
};

export function sensitiveEntries(home = os.homedir(), databasePath = process.env.DATABASE_PATH): Entry[] {
  const dataDirectories = [path.join(home, '.claudeweb'), '/var/lib/claudeweb'];
  if (databasePath) dataDirectories.push(path.dirname(path.resolve(databasePath)));
  return [
    { kind: 'claudeCredentials', paths: [path.join(home, '.claude', '.credentials.json')], names: ['.credentials.json'] },
    { kind: 'browserData', paths: [path.join(home, '.config', 'claudeweb-browser')], names: ['.config/claudeweb-browser'] },
    { kind: 'claudewebData', paths: [...new Set(dataDirectories)], names: ['/var/lib/claudeweb', '.claudeweb/', 'auth.db'] },
    { kind: 'claudewebSettings', paths: ['/etc/claudeweb'], names: ['/etc/claudeweb'] },
    { kind: 'signingKey', paths: [path.join(home, '.claudeweb-signing')], names: ['.claudeweb-signing', 'minisign.key'] },
  ];
}

// The input fields that name what a tool reads, searches or runs; a file's new
// content (Write's `content`, Edit's strings) is not looked at.
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'paths'];
const TEXT_FIELDS = ['command', 'pattern', 'glob'];

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  return [];
}

function inside(candidate: string, root: string) {
  return candidate === root || candidate.startsWith(root.endsWith('/') ? root : `${root}/`);
}

/**
 * The kinds of sensitive information a tool call names, or an empty list.
 * Paths are resolved against the session's folder and `~`; command lines
 * and patterns are searched for the names in the list.
 */
export function findSensitiveAccess(input: unknown, { cwd, home = os.homedir(), entries = sensitiveEntries(home) }: { cwd: string; home?: string; entries?: Entry[] }): SensitiveKind[] {
  if (!input || typeof input !== 'object') return [];
  const fields = input as Record<string, unknown>;
  const found = new Set<SensitiveKind>();
  const expand = (value: string) => (value === '~' || value.startsWith('~/') ? path.join(home, value.slice(1)) : value);

  for (const key of PATH_FIELDS) {
    for (const value of strings(fields[key])) {
      const resolved = path.resolve(cwd, expand(value));
      for (const entry of entries) {
        if (entry.paths.some((root) => inside(resolved, root))) found.add(entry.kind);
      }
    }
  }
  for (const key of TEXT_FIELDS) {
    for (const value of strings(fields[key])) {
      const text = value.replace(/\$HOME|\$\{HOME\}|~(?=\/)/g, home);
      for (const entry of entries) {
        if (entry.names.some((name) => text.includes(name)) || entry.paths.some((root) => text.includes(root))) found.add(entry.kind);
      }
    }
  }
  return [...found];
}

/**
 * Used by Claude's PreToolUse hook to distinguish a direct read of an attached
 * upload from reaching ClaudeWeb's internal data. Detached entries and every
 * other tool still use the normal sensitive-path check.
 */
export async function findSensitiveToolAccess(toolName: unknown, input: unknown, {
  cwd,
  sessionId,
  files,
}: {
  cwd: string;
  sessionId?: string;
  files?: unknown;
}): Promise<SensitiveKind[]> {
  const kinds = findSensitiveAccess(input, { cwd });
  if (toolName !== 'Read' || !sessionId || kinds.length !== 1 || kinds[0] !== 'claudewebData') return kinds;

  const { file_path: filePath, ...otherInput } = input as Record<string, unknown>;
  if (typeof filePath !== 'string' || filePath.split(/[\\/]/).includes('..') || findSensitiveAccess(otherInput, { cwd }).length) return kinds;

  const target = resolve(cwd, filePath.startsWith('~/') ? resolve(os.homedir(), filePath.slice(2)) : filePath);
  const assets = resolve(getGlobalImageAssetsDir());
  if (relative(assets, dirname(target)) !== '') return kinds;

  try {
    const upload = uploadedFilesDb.get(basename(target));
    if (!upload) return kinds;
    // The upload index remembers the first conversation. A later conversation
    // can also read this file when the user attaches it to the current turn.
    if (upload.session_id !== sessionId && !normalizeAttachmentDescriptors(files).some(
      (file) => relative(target, resolve(assets, file.path)) === '',
    )) return kinds;

    // Refuse the exemption if an upload has been replaced with a link, or if
    // any directory component would redirect it outside the expected store.
    const details = await lstat(target);
    if (!details.isFile() || details.nlink !== 1) return kinds;
    const canonicalHome = await realpath(os.homedir());
    const expected = resolve(canonicalHome, '.claudeweb', 'assets', basename(target));
    if (relative(await realpath(target), expected) !== '') return kinds;

    const database = resolve(getDatabasePath());
    const canonicalDatabase = await realpath(database).catch(() => database);
    const protectsDatabase = ['', '-wal', '-shm', '-journal'].some((suffix) =>
      relative(target, database + suffix) === '' || relative(expected, canonicalDatabase + suffix) === '',
    );
    if (!protectsDatabase) return [];
  } catch {
    // Missing upload records or files leave the original confirmation in place.
  }
  return kinds;
}
