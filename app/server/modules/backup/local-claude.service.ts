import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type TransformCallback } from 'node:stream';

import type { BackupArea } from '@/modules/backup/backup-archive.service.js';
import { AppError, normalizeSessionName } from '@/shared/utils.js';

const LOCAL_CLAUDE_USER_FOLDERS = new Set(['commands', 'agents', 'skills', 'output-styles']);
const LOCAL_ROOT_MARKERS = new Set([
  'projects',
  'todos',
  'file-history',
  'CLAUDE.md',
  'history.jsonl',
  'commands',
  'agents',
  'skills',
  'output-styles',
]);
const MAX_SEGMENT_BYTES = 255;
const MAX_ENTRY_PATH_LENGTH = 4096;
const IMPORTED_ROOT_FOLDER = 'imported';
// Ephemeral per-conversation scratch workspaces created by Claude clients when
// chatting without a real code repository (e.g. `scratch-2026-10-04-2c1242`).
const SCRATCH_SEGMENT_PATTERN = /^scratch-\d{4}-\d{2}-\d{2}-[a-z0-9]+$/i;
const TOP_LEVEL_SUBAGENT_PATTERN = /^agent-.+\.jsonl$/i;

export type LocalClaudeClassification =
  | { kind: 'file'; area: BackupArea; segments: string[] }
  | { kind: 'history' }
  | { kind: 'ignored' };

export type ParsedWorkingDirectory = {
  /** Normalized display path (Windows uses `\`, POSIX uses `/`). */
  displayPath: string;
  /** Last directory name (e.g. `ClaudeWeb`, `lenovo`), or null for a bare drive/root. */
  basename: string | null;
  /** True for home folders, Desktop/Downloads/Documents/Temp or drive roots — default to Chat. */
  isCasualOrHome: boolean;
};

export type LocalProjectTargetRecommendation = {
  targetPath: string;
  targetKind: 'chat' | 'existing' | 'imported';
};

/**
 * Strips leading `./` noise and normalizes slashes while keeping path-traversal
 * detection intact. Returns null when the path is unsafe or empty.
 */
function normalizeArchivePath(rawPath: string): string | null {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > MAX_ENTRY_PATH_LENGTH) {
    return null;
  }
  if (rawPath.includes('\0')) return null;
  const slashNormalized = rawPath.replace(/\\/g, '/');
  let cleaned = slashNormalized;
  while (cleaned.startsWith('./')) cleaned = cleaned.slice(2);
  if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) {
    return null;
  }
  const trimmed = cleaned.endsWith('/') ? cleaned.slice(0, -1) : cleaned;
  if (!trimmed) return null;
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return null;
    if (Buffer.byteLength(segment) > MAX_SEGMENT_BYTES) return null;
    if (process.platform === 'win32' && segment.includes(':')) return null;
  }
  return trimmed;
}

function isOsJunk(normalized: string): boolean {
  const segments = normalized.split('/');
  return segments[0] === '__MACOSX' || segments.some((segment) => segment === '.DS_Store' || segment === 'Thumbs.db');
}

/**
 * Finds the root prefix of a local `~/.claude` folder inside an archive:
 * - `.claude/...` -> `".claude/"`
 * - `wrapper/.claude/...` -> `"wrapper/.claude/"`
 * - `projects/...` or `CLAUDE.md` directly at archive root -> `""`
 * - `wrapper/projects/...` (single renamed top-level folder) -> `"wrapper/"`
 *
 * Returns null if the archive does not look like a local Claude Code folder.
 */
export function detectLocalClaudePrefix(rawPaths: string[]): string | null {
  const normalizedPaths: string[] = [];
  for (const raw of rawPaths) {
    const normalized = normalizeArchivePath(raw);
    if (!normalized || isOsJunk(normalized)) continue;
    normalizedPaths.push(normalized);
  }
  if (normalizedPaths.length === 0) return null;

  // 1. Prefer an explicit `.claude/` directory at depth 0 or depth 1 (e.g. `.claude/...` or `backup/.claude/...`).
  const dotClaudeCounts = new Map<string, number>();
  for (const entry of normalizedPaths) {
    const segments = entry.split('/');
    const dotIndex = segments.indexOf('.claude');
    if (dotIndex >= 0 && dotIndex <= 1 && segments.length > dotIndex + 1) {
      const child = segments[dotIndex + 1];
      if (LOCAL_ROOT_MARKERS.has(child)) {
        const prefix = `${segments.slice(0, dotIndex + 1).join('/')}/`;
        dotClaudeCounts.set(prefix, (dotClaudeCounts.get(prefix) ?? 0) + 1);
      }
    }
  }
  if (dotClaudeCounts.size > 0) {
    return [...dotClaudeCounts.entries()].sort((left, right) => right[1] - left[1])[0][0];
  }

  // 2. Direct root layout: `projects/...`, `CLAUDE.md`, `skills/...`, etc.
  if (normalizedPaths.some((entry) => LOCAL_ROOT_MARKERS.has(entry.split('/')[0]))) {
    return '';
  }

  // 3. Single top-level renamed folder (e.g. user renamed `.claude` to `my-claude-backup` before zipping).
  // Never match ClaudeWeb's own archive roots (`claude`, `claudeweb`, `cloudcli`) so a broken ClaudeWeb
  // backup missing `manifest.json` is still rejected as BACKUP_FORMAT_UNKNOWN.
  const firstSegments = new Set(normalizedPaths.map((entry) => entry.split('/')[0]));
  if (firstSegments.size === 1) {
    const wrapper = [...firstSegments][0];
    if (wrapper === 'claude' || wrapper === 'claudeweb' || wrapper === 'cloudcli') {
      return null;
    }
    const hasMarker = normalizedPaths.some((entry) => {
      const segments = entry.split('/');
      return segments.length >= 2 && LOCAL_ROOT_MARKERS.has(segments[1]);
    });
    if (hasMarker) return `${wrapper}/`;
  }

  return null;
}

/**
 * Classifies one entry from a local `~/.claude` archive using a strict allow-list.
 * Unsafe paths (traversal, absolute paths, NUL bytes) throw `BACKUP_UNSAFE_ENTRY`;
 * harmless non-whitelist files (`.credentials.json`, `settings.json`, caches, logs,
 * debug dumps) are safely ignored instead of failing the import.
 */
export function classifyLocalClaudeEntry(rawPath: string, rootPrefix: string): LocalClaudeClassification {
  const normalized = normalizeArchivePath(rawPath);
  if (!normalized) {
    throw new AppError(`The archive contains an unsafe entry path: ${String(rawPath).slice(0, 200)}`, {
      code: 'BACKUP_UNSAFE_ENTRY',
      statusCode: 400,
    });
  }
  if (isOsJunk(normalized)) return { kind: 'ignored' };
  if (rootPrefix && !normalized.startsWith(rootPrefix)) return { kind: 'ignored' };

  const relative = rootPrefix ? normalized.slice(rootPrefix.length) : normalized;
  if (!relative) return { kind: 'ignored' };

  const segments = relative.split('/');
  const head = segments[0];

  if (head === 'projects' && segments.length >= 3) {
    return { kind: 'file', area: 'projects', segments: segments.slice(1) };
  }
  if (head === 'file-history' && segments.length >= 3) {
    return { kind: 'file', area: 'fileHistory', segments: segments.slice(1) };
  }
  if (head === 'todos' && segments.length === 2) {
    return { kind: 'file', area: 'todos', segments: segments.slice(1) };
  }
  if (head === 'CLAUDE.md' && segments.length === 1) {
    return { kind: 'file', area: 'claudeUser', segments: ['CLAUDE.md'] };
  }
  if (LOCAL_CLAUDE_USER_FOLDERS.has(head) && segments.length >= 2) {
    return { kind: 'file', area: 'claudeUser', segments };
  }
  if (head === 'history.jsonl' && segments.length === 1) {
    return { kind: 'history' };
  }

  // Credentials, settings.json (which may carry OS-specific hooks), caches, debug logs, etc.
  return { kind: 'ignored' };
}

/**
 * True for legacy Claude Code subagent transcripts saved next to the parent
 * transcript (`<project>/agent-<id>.jsonl`) rather than under `subagents/`.
 */
export function isTopLevelSubagentTranscript(fileName: string): boolean {
  return TOP_LEVEL_SUBAGENT_PATTERN.test(fileName);
}

/** Recognizes both Windows (`C:\...`, `C:/...`) and POSIX (`/...`) absolute working directories. */
export function isAnyAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value);
}

export type LocalTranscriptMetadata = {
  cwd: string | null;
  sessionId: string | null;
};

/**
 * Reads the working directory and internal `sessionId` from the head of a Claude
 * JSONL transcript using the same precedence as `ClaudeSessionSynchronizer`
 * (preferring the first line that carries both `sessionId` and a valid `cwd`).
 */
export function extractLocalTranscriptMetadata(head: Buffer): LocalTranscriptMetadata {
  let fallbackCwd: string | null = null;
  let fallbackSessionId: string | null = null;

  for (const line of head.toString('utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const data = JSON.parse(line) as Record<string, unknown>;
      const cwd = typeof data.cwd === 'string' && isAnyAbsolutePath(data.cwd) ? data.cwd : null;
      const sessionId = typeof data.sessionId === 'string' && data.sessionId.trim() ? data.sessionId.trim() : null;
      if (cwd && sessionId) {
        return { cwd, sessionId };
      }
      if (!fallbackCwd && cwd) fallbackCwd = cwd;
      if (!fallbackSessionId && sessionId) fallbackSessionId = sessionId;
    } catch {
      // The final line in a truncated head buffer is often partial; ignore it.
    }
  }
  return { cwd: fallbackCwd, sessionId: fallbackSessionId };
}

/** Reads the first absolute `cwd` (Windows or POSIX) from the head of a Claude JSONL transcript. */
export function extractLocalWorkingDirectory(head: Buffer): string | null {
  return extractLocalTranscriptMetadata(head).cwd;
}

/** Parses a Windows or POSIX working directory for display and Chat-vs-Code default classification. */
export function parseAnyWorkingDirectory(cwd: string): ParsedWorkingDirectory {
  const isWindows = /^[A-Za-z]:[\\/]/.test(cwd);
  if (isWindows) {
    const normalized = cwd.replace(/\//g, '\\').replace(/\\+$/, '');
    const driveOnly = /^[A-Za-z]:$/.test(normalized);
    const displayPath = driveOnly ? `${normalized}\\` : normalized;
    const parts = normalized.split('\\').filter(Boolean);
    const basename = parts.length > 1 ? parts[parts.length - 1] : null;
    const isHome = /^[A-Za-z]:\\Users\\[^\\]+$/i.test(normalized);
    const isCasual = /^[A-Za-z]:\\Users\\[^\\]+\\(Desktop|Documents|Downloads|Temp)$/i.test(normalized)
      || /^[A-Za-z]:\\(Temp|Windows\\Temp)(\\|$)/i.test(normalized)
      || /^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Local\\Temp(\\|$)/i.test(normalized)
      || /^[A-Za-z]:\\Users\\[^\\]+\\AppData\\(Local|Roaming)\\Claude(\\|$)/i.test(normalized)
      || /^[A-Za-z]:\\Users\\[^\\]+\\\.claude(web)?(\\|$)/i.test(normalized);
    const isScratch = parts.some((segment) => SCRATCH_SEGMENT_PATTERN.test(segment));
    return { displayPath, basename, isCasualOrHome: driveOnly || isHome || isCasual || isScratch };
  }

  const normalized = path.posix.normalize(cwd).replace(/\/+$/, '') || '/';
  const parts = normalized.split('/').filter(Boolean);
  const basename = parts.length > 0 ? parts[parts.length - 1] : null;
  const isHome = /^\/(Users|home)\/[^/]+$/.test(normalized) || normalized === '/root' || normalized === '/';
  const isCasual = /^\/(Users|home)\/[^/]+\/(Desktop|Documents|Downloads|tmp)$/i.test(normalized)
    || /^\/(private\/)?(tmp|var\/tmp|var\/folders)(\/|$)/i.test(normalized)
    || /^\/Users\/[^/]+\/Library\/(Application Support\/Claude|Caches)(\/|$)/i.test(normalized)
    || /^\/((Users|home)\/[^/]+|root)\/\.claude(web)?(\/|$)/i.test(normalized);
  const isScratch = parts.some((segment) => SCRATCH_SEGMENT_PATTERN.test(segment));
  return { displayPath: normalized, basename, isCasualOrHome: isHome || isCasual || isScratch };
}

/** Turns an arbitrary folder name into a safe single directory segment under `~/imported/`. */
export function sanitizeImportedFolderName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[/\\:\0<>|"?*]/g, '-')
    .replace(/^\.+/, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return cleaned || 'project';
}

function allocateUniqueImportedName(base: string, usedNames: Set<string>): string {
  const lower = base.toLowerCase();
  if (!usedNames.has(lower)) {
    usedNames.add(lower);
    return base;
  }
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!usedNames.has(candidate.toLowerCase())) {
      usedNames.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `${base}-${randomBytes(3).toString('hex')}`;
  usedNames.add(fallback.toLowerCase());
  return fallback;
}

/**
 * Chooses a sensible default destination on this server for one local Claude Code project:
 * 1. Home / Desktop / Downloads / unknown casual folders -> Chat (`homeDirectory`).
 * 2. Local project whose basename matches an existing server project folder -> that existing folder.
 * 3. Other local code projects -> a dedicated archive folder under `<homeDirectory>/imported/<name>`.
 */
export function recommendLocalProjectTarget(
  sourcePath: string | null,
  encodedFolder: string,
  homeDirectory: string,
  existingFolders: Array<{ path: string; name: string }>,
  usedImportedNames: Set<string>,
): LocalProjectTargetRecommendation {
  const home = path.resolve(homeDirectory);
  if (!sourcePath) {
    return { targetPath: home, targetKind: 'chat' };
  }
  const parsed = parseAnyWorkingDirectory(sourcePath);
  if (parsed.isCasualOrHome || !parsed.basename) {
    return { targetPath: home, targetKind: 'chat' };
  }

  // Match against an already-existing folder on this server by exact directory name (case-insensitive).
  const lowerBase = parsed.basename.toLowerCase();
  const matched = existingFolders.find((folder) => path.basename(folder.path).toLowerCase() === lowerBase)
    ?? existingFolders.find((folder) => folder.name.toLowerCase() === lowerBase);
  if (matched) {
    return { targetPath: path.resolve(matched.path), targetKind: 'existing' };
  }

  const folderSegment = allocateUniqueImportedName(
    sanitizeImportedFolderName(parsed.basename || encodedFolder),
    usedImportedNames,
  );
  return {
    targetPath: path.join(home, IMPORTED_ROOT_FOLDER, folderSegment),
    targetKind: 'imported',
  };
}

/**
 * Ensures a caller-supplied destination path for a local `.claude` project stays
 * strictly inside `homeDirectory` and never points into hidden folders (`.claude`, `.ssh`, ...).
 */
export function validateLocalProjectTarget(targetPath: unknown, homeDirectory: string): string {
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    throw new AppError('Choose a valid target folder for the imported project', {
      code: 'BACKUP_SELECTION_INVALID',
      statusCode: 400,
    });
  }
  const home = path.resolve(homeDirectory);
  const resolved = path.resolve(targetPath);
  if (resolved === home) return home;

  const relative = path.relative(home, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new AppError('Imported project folders must stay inside the home directory', {
      code: 'BACKUP_SELECTION_INVALID',
      statusCode: 400,
    });
  }
  const segments = relative.split(path.sep);
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) {
    throw new AppError('Imported project folders cannot point into hidden directories', {
      code: 'BACKUP_SELECTION_INVALID',
      statusCode: 400,
    });
  }
  return resolved;
}

/**
 * Rewrites top-level JSON `"cwd"` fields in a Claude transcript line-by-line to
 * `targetPath` so Claude CLI can resume imported Windows/macOS/Linux sessions on
 * this Linux server without mutating message content.
 */
export class TargetPathTranscriptRewrite extends Transform {
  private rest = '';

  constructor(private readonly targetPath: string) {
    super();
  }

  private rewriteLine(line: string): string {
    if (!line.includes('"cwd"')) return line;
    const hasCarriage = line.endsWith('\r');
    const body = hasCarriage ? line.slice(0, -1) : line;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.cwd === 'string') {
        parsed.cwd = this.targetPath;
        return JSON.stringify(parsed) + (hasCarriage ? '\r' : '');
      }
    } catch {
      // Non-JSON or malformed line: preserve verbatim.
    }
    return line;
  }

  private rewriteChunk(text: string): string {
    return text.split('\n').map((line) => this.rewriteLine(line)).join('\n');
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    const text = this.rest + chunk.toString('utf8');
    const end = text.lastIndexOf('\n');
    if (end === -1) {
      this.rest = text;
    } else {
      this.rest = text.slice(end + 1);
      this.push(Buffer.from(this.rewriteChunk(text.slice(0, end)) + '\n', 'utf8'));
    }
    callback();
  }

  override _flush(callback: TransformCallback): void {
    if (this.rest) {
      this.push(Buffer.from(this.rewriteLine(this.rest), 'utf8'));
    }
    callback();
  }
}

/** Parses `sessionId -> display` titles from a local Claude `history.jsonl` buffer. */
export function parseHistoryDisplayMap(buffer: Buffer): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of buffer.toString('utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      const sessionId = typeof row.sessionId === 'string' ? row.sessionId.trim() : '';
      const display = typeof row.display === 'string' ? row.display.trim() : '';
      if (!sessionId || !display || display.startsWith('/')) continue;
      if (!map.has(sessionId)) {
        const cleaned = normalizeSessionName(display, '');
        if (cleaned) map.set(sessionId, cleaned);
      }
    } catch {
      // Ignore partial or malformed lines.
    }
  }
  return map;
}

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeFileAtomically(filePath: string, content: Buffer | string, mode = 0o600): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = path.join(path.dirname(filePath), `.${randomBytes(6).toString('hex')}.claudeweb-merge.tmp`);
  try {
    await writeFile(temp, content, { mode });
    await rename(temp, filePath);
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

/**
 * Idempotently writes or appends markdown memory (`CLAUDE.md` or project `memory/MEMORY.md`).
 * - When the destination does not exist yet: writes the incoming content verbatim.
 * - When the destination exists (e.g. ClaudeWeb's seeded `~/.claude/CLAUDE.md` or existing
 *   project memory): appends a hash-marked block so repeated imports never duplicate content
 *   and never overwrite existing memory or ClaudeWeb's environment block.
 */
export async function mergeMarkdownMemoryFile(
  destination: string,
  incomingBuffer: Buffer,
  sectionHeading: string,
): Promise<'written' | 'merged' | 'skipped'> {
  const incoming = incomingBuffer.toString('utf8').replace(/\r\n/g, '\n').trim();
  if (!incoming) return 'skipped';

  const existing = await readTextIfExists(destination);
  if (existing === null) {
    await writeFileAtomically(destination, `${incoming}\n`, 0o600);
    return 'written';
  }

  const normalizedExisting = existing.replace(/\r\n/g, '\n').trim();
  if (normalizedExisting === incoming) return 'skipped';

  const hash = sha256Hex(incoming).slice(0, 12);
  const startMarker = `<!-- claudeweb:imported:${hash} -->`;
  const endMarker = `<!-- /claudeweb:imported:${hash} -->`;
  if (existing.includes(startMarker)) return 'skipped';

  const base = existing.replace(/\s*$/, '');
  const appended = `${base ? `${base}\n\n` : ''}${startMarker}\n## ${sectionHeading}\n\n${incoming}\n${endMarker}\n`;
  await writeFileAtomically(destination, appended, 0o600);
  return 'merged';
}

/**
 * Idempotently saves a non-index project memory file (e.g. `memory/architecture.md`):
 * - If no file exists at `destination`, writes it there.
 * - If a file exists with identical content, skips it (idempotent retry).
 * - If a different file exists at `destination`, writes `<stem>-imported-<hash6><ext>`
 *   (and skips if that deterministic target already exists from an earlier attempt).
 */
export async function mergeProjectMemoryTopicFile(
  destination: string,
  incomingBuffer: Buffer,
): Promise<'written' | 'skipped'> {
  const incomingHash = sha256Hex(incomingBuffer);
  let existingBuffer: Buffer | null = null;
  try {
    const stats = await lstat(destination);
    if (stats.isFile()) {
      existingBuffer = await readFile(destination);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
  }

  if (existingBuffer === null) {
    await writeFileAtomically(destination, incomingBuffer, 0o600);
    return 'written';
  }
  if (sha256Hex(existingBuffer) === incomingHash) {
    return 'skipped';
  }

  const ext = path.extname(destination);
  const stem = ext ? destination.slice(0, -ext.length) : destination;
  const conflictDest = `${stem}-imported-${incomingHash.slice(0, 6)}${ext}`;
  try {
    await lstat(conflictDest);
    return 'skipped';
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
  }
  await writeFileAtomically(conflictDest, incomingBuffer, 0o600);
  return 'written';
}
