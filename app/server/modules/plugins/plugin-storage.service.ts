import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { AppError } from '@/shared/utils.js';

const STORAGE_SCHEMA = 1;
const DEFAULT_MAX_VALUE_BYTES = 256 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

type StoredEntry = { value: unknown; revision: number; updatedAt: number };
type StoredFile = { schema: number; revision: number; entries: Record<string, StoredEntry> };

export type PluginStorageChange = {
  pluginName: string;
  key: string;
  revision: number;
  deleted: boolean;
};

type PluginStorageOptions = {
  /** Resolves (and creates) the plugin's PLUGIN_DATA_DIR. */
  getDataDir: (pluginName: string) => string;
  maxValueBytes?: number;
  maxTotalBytes?: number;
  now?: () => number;
  onChange?: (change: PluginStorageChange) => void;
  onWarning?: (pluginName: string, message: string) => void;
};

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MiB`;
  if (bytes >= 1024) return `${Math.round((bytes / 1024) * 10) / 10} KiB`;
  return `${bytes} bytes`;
}

function validateKey(key: unknown): string {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key) || key.includes('..')) {
    throw new AppError('Storage key must be 1-128 characters of letters, digits and . _ : / - (starting with a letter or digit)', {
      code: 'INVALID_PLUGIN_STORAGE_KEY',
      statusCode: 400,
    });
  }
  return key;
}

function parseIfRevision(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new AppError('ifRevision must be a non-negative integer', { code: 'INVALID_PLUGIN_STORAGE_REVISION', statusCode: 400 });
  }
  return parsed;
}

/**
 * Small key-value store per plugin, kept as `kv.json` in the plugin's data
 * directory so plugins can sync settings across devices without writing a
 * backend. Writes are atomic (temp file + rename) and support per-key
 * optimistic locking through `ifRevision` (0 means "must not exist yet").
 */
export function createPluginStorageService(options: PluginStorageOptions) {
  const maxValueBytes = options.maxValueBytes ?? DEFAULT_MAX_VALUE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const now = options.now ?? (() => Date.now());

  function filePath(pluginName: string): string {
    return path.join(options.getDataDir(pluginName), 'kv.json');
  }

  function read(pluginName: string): StoredFile & { readOnly: boolean } {
    const target = filePath(pluginName);
    let raw: string;
    try {
      raw = fs.readFileSync(target, 'utf8');
    } catch {
      return { schema: STORAGE_SCHEMA, revision: 0, entries: {}, readOnly: false };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredFile>;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.entries !== 'object' || parsed.entries === null) {
        throw new Error('missing entries');
      }
      const schema = typeof parsed.schema === 'number' ? parsed.schema : STORAGE_SCHEMA;
      return {
        schema,
        revision: typeof parsed.revision === 'number' ? parsed.revision : 0,
        entries: parsed.entries as Record<string, StoredEntry>,
        // Written by a newer ClaudeWeb (e.g. after a rollback): read it, never overwrite it.
        readOnly: schema > STORAGE_SCHEMA,
      };
    } catch {
      const backup = path.join(path.dirname(target), `kv.corrupt-${now()}.json`);
      try { fs.renameSync(target, backup); } catch { /* keep going with an empty store */ }
      options.onWarning?.(pluginName, `Plugin storage was unreadable and has been moved to ${path.basename(backup)}`);
      return { schema: STORAGE_SCHEMA, revision: 0, entries: {}, readOnly: false };
    }
  }

  function write(pluginName: string, data: StoredFile): void {
    const target = filePath(pluginName);
    const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ schema: STORAGE_SCHEMA, revision: data.revision, entries: data.entries }), { mode: 0o600 });
      fs.renameSync(temp, target);
    } finally {
      try { fs.unlinkSync(temp); } catch { /* already renamed */ }
    }
  }

  function assertWritable(pluginName: string, data: { readOnly: boolean }): void {
    if (data.readOnly) {
      throw new AppError(`Storage for "${pluginName}" was written by a newer ClaudeWeb and is read-only here`, {
        code: 'PLUGIN_STORAGE_SCHEMA_NEWER',
        statusCode: 409,
      });
    }
  }

  function checkRevision(key: string, entry: StoredEntry | undefined, ifRevision: number | undefined): void {
    if (ifRevision === undefined) return;
    const current = entry?.revision ?? 0;
    if (current !== ifRevision) {
      throw new AppError(`Storage key "${key}" changed (revision ${current}, expected ${ifRevision})`, {
        code: 'PLUGIN_STORAGE_CONFLICT',
        statusCode: 409,
        details: { key, currentRevision: current },
      });
    }
  }

  return {
    list(pluginName: string) {
      const data = read(pluginName);
      const keys = Object.entries(data.entries).map(([key, entry]) => ({
        key,
        revision: entry.revision,
        updatedAt: entry.updatedAt,
        bytes: Buffer.byteLength(JSON.stringify(entry.value) ?? ''),
      }));
      return {
        revision: data.revision,
        totalBytes: Buffer.byteLength(JSON.stringify(data.entries)),
        maxTotalBytes,
        keys,
      };
    },

    get(pluginName: string, keyInput: unknown) {
      const key = validateKey(keyInput);
      const entry = read(pluginName).entries[key];
      if (!entry) return { key, exists: false, value: null, revision: 0, updatedAt: null };
      return { key, exists: true, value: entry.value, revision: entry.revision, updatedAt: entry.updatedAt };
    },

    set(pluginName: string, keyInput: unknown, value: unknown, setOptions: { ifRevision?: unknown } = {}) {
      const key = validateKey(keyInput);
      const ifRevision = parseIfRevision(setOptions.ifRevision);
      if (value === undefined) {
        throw new AppError('Storage value is required (use delete to remove a key)', { code: 'INVALID_PLUGIN_STORAGE_VALUE', statusCode: 400 });
      }
      let serialized: string;
      try {
        serialized = JSON.stringify(value);
      } catch {
        throw new AppError('Storage value must be JSON-serializable', { code: 'INVALID_PLUGIN_STORAGE_VALUE', statusCode: 400 });
      }
      if (serialized === undefined) {
        throw new AppError('Storage value must be JSON-serializable', { code: 'INVALID_PLUGIN_STORAGE_VALUE', statusCode: 400 });
      }
      if (Buffer.byteLength(serialized) > maxValueBytes) {
        throw new AppError(`Storage value exceeds ${formatBytes(maxValueBytes)}`, { code: 'PLUGIN_STORAGE_QUOTA', statusCode: 413 });
      }

      const data = read(pluginName);
      assertWritable(pluginName, data);
      const previous = data.entries[key];
      checkRevision(key, previous, ifRevision);
      const entry: StoredEntry = { value: JSON.parse(serialized), revision: (previous?.revision ?? 0) + 1, updatedAt: now() };
      const entries = { ...data.entries, [key]: entry };
      if (Buffer.byteLength(JSON.stringify(entries)) > maxTotalBytes) {
        throw new AppError(`Plugin storage would exceed ${formatBytes(maxTotalBytes)}`, { code: 'PLUGIN_STORAGE_QUOTA', statusCode: 413 });
      }
      write(pluginName, { schema: STORAGE_SCHEMA, revision: data.revision + 1, entries });
      options.onChange?.({ pluginName, key, revision: entry.revision, deleted: false });
      return { key, revision: entry.revision, updatedAt: entry.updatedAt };
    },

    delete(pluginName: string, keyInput: unknown, deleteOptions: { ifRevision?: unknown } = {}) {
      const key = validateKey(keyInput);
      const ifRevision = parseIfRevision(deleteOptions.ifRevision);
      const data = read(pluginName);
      const previous = data.entries[key];
      checkRevision(key, previous, ifRevision);
      if (!previous) return { key, deleted: false };
      assertWritable(pluginName, data);
      const entries = { ...data.entries };
      delete entries[key];
      write(pluginName, { schema: STORAGE_SCHEMA, revision: data.revision + 1, entries });
      options.onChange?.({ pluginName, key, revision: 0, deleted: true });
      return { key, deleted: true };
    },
  };
}

export type PluginStorageService = ReturnType<typeof createPluginStorageService>;
