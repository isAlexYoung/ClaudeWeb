import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { spawn } from 'cross-spawn';
import { x as extractTar } from 'tar';

import { AppError } from '@/shared/utils.js';

import { isValidSemverRange } from './plugin-ecosystem-contract.js';
import {
  createPluginGitError,
  createPluginGitSpawnError,
  getPluginGitSpawnOptions,
  stopPluginGitOnServerExit,
} from './plugin-git.service.js';

/** Where an installed plugin came from; kept in plugins.json so updates know what to do. */
export type PluginSource =
  | { kind: 'git'; url: string; ref: string | null; directory: string | null }
  | { kind: 'npm'; spec: string; package: string; range: string | null }
  | { kind: 'archive'; filename: string | null };

const GIT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;
const NPM_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const DIST_TAG_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const NPM_TIMEOUT_MS = 2 * 60 * 1000;

export const ARCHIVE_LIMITS = { files: 20_000, bytes: 200 * 1024 * 1024 } as const;

const invalid = (message: string) => new AppError(message, { code: 'INVALID_PLUGIN_SOURCE', statusCode: 400 });

function safeRelativeDirectory(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 200) throw invalid('directory must be a relative path');
  const normalized = value.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').some((part) => part === '..' || part === '')) {
    throw invalid('directory must be a relative path inside the repository');
  }
  return normalized;
}

/**
 * Reads what the user (or an index) typed:
 * - `https://host/owner/repo` or `git@host:owner/repo`, optionally `#<tag|branch|commit>`
 *   (a `git+` prefix as written in package.json is accepted);
 * - `npm:<package>` or `npm:<package>@<range|tag>`.
 * `directory` picks a plugin inside a repository that holds several.
 * `anyGitScheme` also accepts other git URLs (http://, file://): the registry's own
 * callers and stored sources use it; what users and indexes type stays limited to
 * https://, ssh:// and git@.
 */
export function parsePluginSource(input: unknown, options: { directory?: unknown; anyGitScheme?: boolean } = {}): PluginSource {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) throw invalid('Enter a Git repository URL or npm:<package>');
  if (text.startsWith('-')) throw invalid('The source must not start with "-"');

  if (text.startsWith('npm:')) {
    const spec = text.slice(4).trim();
    const at = spec.lastIndexOf('@');
    const name = at > 0 ? spec.slice(0, at) : spec;
    const range = at > 0 ? spec.slice(at + 1) : null;
    if (!NPM_NAME_PATTERN.test(name) || name.length > 214) throw invalid(`"${name}" is not an npm package name`);
    if (range !== null && !isValidSemverRange(range) && !DIST_TAG_PATTERN.test(range)) {
      throw invalid(`"${range}" is not a version range or dist-tag`);
    }
    if (/\s/.test(spec)) throw invalid('The npm package must not contain spaces');
    return { kind: 'npm', spec: range ? `${name}@${range}` : name, package: name, range };
  }

  const withoutPrefix = text.replace(/^git\+(?=https:\/\/|ssh:\/\/)/, '');
  const hash = withoutPrefix.indexOf('#');
  const url = hash >= 0 ? withoutPrefix.slice(0, hash) : withoutPrefix;
  const ref = hash >= 0 ? withoutPrefix.slice(hash + 1) : '';
  if (!options.anyGitScheme && !url.startsWith('https://') && !url.startsWith('git@') && !url.startsWith('ssh://')) {
    throw new AppError('URL must start with https:// or git@ (or use npm:<package>)', { code: 'INVALID_PLUGIN_URL', statusCode: 400 });
  }
  if (/\s/.test(url)) throw invalid('The URL must not contain spaces');
  if (ref && (!GIT_REF_PATTERN.test(ref) || ref.includes('..'))) throw invalid(`"${ref}" is not a Git tag, branch or commit`);
  return { kind: 'git', url, ref: ref || null, directory: safeRelativeDirectory(options.directory) };
}

/** The source as one line, for logs and the details dialog. */
export function describePluginSource(source: PluginSource): string {
  if (source.kind === 'npm') return `npm:${source.spec}`;
  if (source.kind === 'archive') return source.filename ? `upload: ${source.filename}` : 'upload';
  return `${source.url}${source.ref ? `#${source.ref}` : ''}${source.directory ? ` (${source.directory})` : ''}`;
}

/** A directory name for the plugin: the repository (or sub-directory) name for git sources. */
export function directoryNameForSource(source: PluginSource): string | null {
  if (source.kind !== 'git') return null;
  const base = source.directory ? source.directory.split('/').pop() : source.url.replace(/\.git$/, '').replace(/\/$/, '').split(/[/:]/).pop();
  return base && /^[a-zA-Z0-9_.-]+$/.test(base) ? base : null;
}

type ProcessResult = { code: number | null; stdout: string; stderr: string };

function run(command: string, args: string[], options: { cwd?: string; timeoutMs: number; git?: boolean }): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.git ? getPluginGitSpawnOptions() : {}),
    });
    if (options.git) stopPluginGitOnServerExit(child);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new AppError(`${command} ${args[0]} timed out`, { code: 'PLUGIN_SOURCE_TIMEOUT', statusCode: 504 }));
    }, options.timeoutMs);
    child.stdout?.on('data', (data) => { stdout += data.toString(); });
    child.stderr?.on('data', (data) => { stderr += data.toString(); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(Object.assign(error, { spawnFailed: true }));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function git(args: string[], cwd?: string): Promise<void> {
  let result: ProcessResult;
  try {
    result = await run('git', args, { cwd, timeoutMs: 10 * 60 * 1000, git: true });
  } catch (error) {
    if ((error as { spawnFailed?: boolean }).spawnFailed) throw createPluginGitSpawnError('install', error as NodeJS.ErrnoException);
    throw error;
  }
  if (result.code !== 0) {
    const failure = createPluginGitError('install', result.code, result.stderr);
    console.error(`[Plugins] git ${args[0]} failed (exit code ${result.code}, ${failure.code}):\n${String((failure.details as { gitOutput?: string })?.gitOutput ?? '')}`);
    throw failure;
  }
}

/**
 * Clones a git source into `destination` (which must not exist yet) and
 * returns the plugin's root: the checkout, or its `directory`.
 */
export async function cloneGitSource(source: Extract<PluginSource, { kind: 'git' }>, destination: string): Promise<string> {
  if (!source.ref) {
    await git(['clone', '--depth', '1', '--', source.url, destination]);
  } else if (COMMIT_PATTERN.test(source.ref)) {
    await git(['clone', '--no-checkout', '--', source.url, destination]);
    await git(['-c', 'advice.detachedHead=false', 'checkout', '--detach', source.ref], destination);
  } else {
    await git(['-c', 'advice.detachedHead=false', 'clone', '--depth', '1', '--branch', source.ref, '--', source.url, destination]);
  }
  if (!source.directory) return destination;
  const root = path.resolve(destination, source.directory);
  if (!root.startsWith(path.resolve(destination) + path.sep) || !fs.existsSync(path.join(root, 'manifest.json'))) {
    throw new AppError(`The repository has no plugin in "${source.directory}"`, { code: 'PLUGIN_SOURCE_NO_MANIFEST', statusCode: 422 });
  }
  return root;
}

/** The commit a checkout is on (`git rev-parse HEAD`), lower-case. */
export async function readGitHead(directory: string): Promise<string> {
  let result: ProcessResult;
  try {
    result = await run('git', ['rev-parse', 'HEAD'], { cwd: directory, timeoutMs: 30_000, git: true });
  } catch (error) {
    if ((error as { spawnFailed?: boolean }).spawnFailed) throw createPluginGitSpawnError('install', error as NodeJS.ErrnoException);
    throw error;
  }
  if (result.code !== 0) throw createPluginGitError('install', result.code, result.stderr);
  return result.stdout.trim().toLowerCase();
}

/** A full commit id, as an index pins a git source with. */
export const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/;
/** A Subresource Integrity value (`sha512-<base64>`), as npm reports a package's digest. */
export const INTEGRITY_PATTERN = /^(sha256|sha384|sha512)-[A-Za-z0-9+/]+={0,2}$/;

/** Whether `file` has the digest `integrity` (one SRI value, e.g. npm's `dist.integrity`). */
export function fileMatchesIntegrity(file: string, integrity: string): boolean {
  const match = INTEGRITY_PATTERN.exec(integrity);
  if (!match) return false;
  const actual = crypto.createHash(match[1]).update(fs.readFileSync(file)).digest('base64');
  const expected = integrity.slice(match[1].length + 1);
  return actual.length === expected.length && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

/** Downloads an npm package with `npm pack` (so the user's npm registry, auth and proxy settings apply). */
export async function packNpmSource(source: Extract<PluginSource, { kind: 'npm' }>, workDir: string) {
  let result: ProcessResult;
  try {
    result = await run('npm', ['pack', source.spec, '--json', '--ignore-scripts', '--pack-destination', workDir], { cwd: workDir, timeoutMs: NPM_TIMEOUT_MS });
  } catch (error) {
    if ((error as { spawnFailed?: boolean }).spawnFailed) {
      throw new AppError('npm is not installed on the server', { code: 'PLUGIN_NPM_UNAVAILABLE', statusCode: 503 });
    }
    throw error;
  }
  if (result.code !== 0) {
    const reason = result.stderr.split('\n').map((line) => line.trim()).filter((line) => /^npm (ERR!|error)/.test(line)).slice(-3).join(' ')
      || result.stderr.trim().slice(-500);
    const notFound = /E404|404 Not Found|No matching version|ETARGET/.test(result.stderr);
    throw new AppError(`Could not download ${source.spec} from npm${reason ? `: ${reason}` : ''}`, {
      code: notFound ? 'PLUGIN_NPM_NOT_FOUND' : 'PLUGIN_NPM_FAILED',
      statusCode: notFound ? 404 : 502,
    });
  }
  let packed: unknown;
  try {
    const start = result.stdout.indexOf('[');
    packed = JSON.parse(result.stdout.slice(start >= 0 ? start : 0));
  } catch {
    throw new AppError('npm pack printed no package information', { code: 'PLUGIN_NPM_FAILED', statusCode: 502 });
  }
  const info = Array.isArray(packed) ? packed[0] as Record<string, unknown> : null;
  if (!info || typeof info.filename !== 'string') {
    throw new AppError('npm pack printed no package information', { code: 'PLUGIN_NPM_FAILED', statusCode: 502 });
  }
  const tarball = path.join(workDir, path.basename(info.filename));
  if (!fs.existsSync(tarball)) throw new AppError('npm pack did not write the package', { code: 'PLUGIN_NPM_FAILED', statusCode: 502 });
  return {
    tarball,
    name: typeof info.name === 'string' ? info.name : source.package,
    version: typeof info.version === 'string' ? info.version : null,
    integrity: typeof info.integrity === 'string' ? info.integrity : null,
  };
}

/**
 * Unpacks a `.tgz` (or `.tar`) into `destination` and returns the plugin's
 * root: the archive's top level, or its single top-level folder (npm packs
 * put everything under `package/`). Only files and folders are written;
 * links, devices and paths outside the destination are skipped.
 */
export async function extractPluginArchive(file: string, destination: string): Promise<string> {
  fs.mkdirSync(destination, { recursive: true });
  let files = 0;
  let bytes = 0;
  let tooLarge = false;
  try {
    await extractTar({
      file,
      cwd: destination,
      strict: true,
      preservePaths: false,
      filter: (_entryPath: string, entry: unknown) => {
        const { type, size } = entry as { type?: string; size?: number };
        if (type !== 'File' && type !== 'OldFile' && type !== 'ContiguousFile' && type !== 'Directory') return false;
        files += 1;
        bytes += typeof size === 'number' ? size : 0;
        if (files > ARCHIVE_LIMITS.files || bytes > ARCHIVE_LIMITS.bytes) {
          tooLarge = true;
          return false;
        }
        return true;
      },
    });
  } catch (error) {
    throw new AppError(`The archive could not be unpacked: ${error instanceof Error ? error.message : String(error)}`, {
      code: 'PLUGIN_ARCHIVE_INVALID',
      statusCode: 422,
    });
  }
  if (tooLarge) {
    throw new AppError(`The archive holds more than ${ARCHIVE_LIMITS.files} files or ${ARCHIVE_LIMITS.bytes / (1024 * 1024)} MiB`, {
      code: 'PLUGIN_ARCHIVE_TOO_LARGE',
      statusCode: 413,
    });
  }
  if (fs.existsSync(path.join(destination, 'manifest.json'))) return destination;
  const top = fs.readdirSync(destination, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.'));
  if (top.length === 1 && top[0].isDirectory() && fs.existsSync(path.join(destination, top[0].name, 'manifest.json'))) {
    return path.join(destination, top[0].name);
  }
  throw new AppError('The archive does not contain a manifest.json', { code: 'PLUGIN_SOURCE_NO_MANIFEST', statusCode: 422 });
}
