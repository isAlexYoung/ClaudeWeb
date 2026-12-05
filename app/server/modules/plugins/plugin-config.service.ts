import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { AppError } from '@/shared/utils.js';

import {
  CONFIG_SCHEMA_LIMITS,
  effectiveConfigValues,
  type PluginConfigSchema,
  validateConfigValues,
} from './plugin-ecosystem-contract.js';

const CONFIG_FILE_SCHEMA = 1;

type StoredConfig = {
  schema: number;
  revision: number;
  values: Record<string, unknown>;
  secrets: Record<string, string>;
  updatedAt: number | null;
};

export type PluginConfigChange = { pluginName: string; revision: number; keys: string[] };

/** What the browser may see: settings without secret values. */
export type PluginPublicConfig = {
  schema: PluginConfigSchema;
  values: Record<string, unknown>;
  /** For each secret setting, whether it has a value. */
  secrets: Record<string, boolean>;
  /** Required settings that have no value yet. */
  missingRequired: string[];
  revision: number;
  updatedAt: number | null;
};

type PluginConfigOptions = {
  getDataDir: (pluginName: string) => string;
  /** The plugin's normalized `configSchema`, or null when it declares none. */
  getSchema: (pluginName: string) => PluginConfigSchema | null;
  now?: () => number;
  onChange?: (change: PluginConfigChange) => void;
  onWarning?: (pluginName: string, message: string) => void;
};

/**
 * Settings declared by a plugin's `configSchema`, kept as `config.json` in its
 * data directory (temp file + rename, mode 0600). Secret settings (`x-secret`)
 * are stored next to the others but only ever leave the server through the
 * backend host API; the browser learns whether each one is set.
 */
export function createPluginConfigService(options: PluginConfigOptions) {
  const now = options.now ?? (() => Date.now());
  const listeners = new Set<(change: PluginConfigChange) => void>();

  const filePath = (pluginName: string) => path.join(options.getDataDir(pluginName), 'config.json');

  function requireSchema(pluginName: string): PluginConfigSchema {
    const schema = options.getSchema(pluginName);
    if (!schema) {
      throw new AppError(`Plugin "${pluginName}" declares no configSchema`, { code: 'PLUGIN_CONFIG_UNDECLARED', statusCode: 404 });
    }
    return schema;
  }

  function read(pluginName: string): StoredConfig & { readOnly: boolean } {
    const target = filePath(pluginName);
    let raw: string;
    try {
      raw = fs.readFileSync(target, 'utf8');
    } catch {
      return { schema: CONFIG_FILE_SCHEMA, revision: 0, values: {}, secrets: {}, updatedAt: null, readOnly: false };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredConfig>;
      if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
      const schema = typeof parsed.schema === 'number' ? parsed.schema : CONFIG_FILE_SCHEMA;
      const secrets: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed.secrets ?? {})) {
        if (typeof value === 'string') secrets[key] = value;
      }
      return {
        schema,
        revision: typeof parsed.revision === 'number' ? parsed.revision : 0,
        values: parsed.values && typeof parsed.values === 'object' ? parsed.values : {},
        secrets,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : null,
        // Written by a newer ClaudeWeb: read it, never overwrite it.
        readOnly: schema > CONFIG_FILE_SCHEMA,
      };
    } catch {
      const backup = path.join(path.dirname(target), `config.corrupt-${now()}.json`);
      try { fs.renameSync(target, backup); } catch { /* start over with defaults */ }
      options.onWarning?.(pluginName, `Plugin settings were unreadable and have been moved to ${path.basename(backup)}`);
      return { schema: CONFIG_FILE_SCHEMA, revision: 0, values: {}, secrets: {}, updatedAt: null, readOnly: false };
    }
  }

  function write(pluginName: string, data: StoredConfig): void {
    const target = filePath(pluginName);
    const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ ...data, schema: CONFIG_FILE_SCHEMA }), { mode: 0o600 });
      fs.renameSync(temp, target);
    } finally {
      try { fs.unlinkSync(temp); } catch { /* already renamed */ }
    }
  }

  function view(schema: PluginConfigSchema, data: StoredConfig) {
    const values = effectiveConfigValues(schema, data.values);
    const secrets: Record<string, boolean> = {};
    const secretValues: Record<string, string> = {};
    for (const field of schema.fields) {
      if (!field.secret) continue;
      delete values[field.key];
      const stored = data.secrets[field.key];
      secrets[field.key] = typeof stored === 'string' && stored !== '';
      if (secrets[field.key]) secretValues[field.key] = stored;
    }
    const missingRequired = schema.fields
      .filter((field) => field.required && (field.secret ? !secrets[field.key] : values[field.key] === undefined || values[field.key] === ''))
      .map((field) => field.key);
    return { values, secrets, secretValues, missingRequired };
  }

  return {
    /** Settings for the browser and the host's form: never contains a secret value. */
    getPublic(pluginName: string): PluginPublicConfig {
      const schema = requireSchema(pluginName);
      const data = read(pluginName);
      const { values, secrets, missingRequired } = view(schema, data);
      return { schema, values, secrets, missingRequired, revision: data.revision, updatedAt: data.updatedAt };
    },

    /** Settings for the plugin's own backend, secrets included. */
    getForBackend(pluginName: string) {
      const schema = requireSchema(pluginName);
      const data = read(pluginName);
      const { values, secretValues, missingRequired } = view(schema, data);
      return { values: { ...values, ...secretValues }, missingRequired, revision: data.revision, updatedAt: data.updatedAt };
    },

    /**
     * Applies a patch: a value sets a setting, `null` resets it to its default
     * (for a secret: removes it). Settings left out keep their value.
     */
    update(pluginName: string, patch: unknown): PluginPublicConfig {
      const schema = requireSchema(pluginName);
      const checked = validateConfigValues(schema, patch, { partial: true });
      if (!checked.valid) {
        throw new AppError(checked.error, { code: 'PLUGIN_CONFIG_INVALID', statusCode: 400, details: { field: checked.field } });
      }
      const data = read(pluginName);
      if (data.readOnly) {
        throw new AppError(`Settings for "${pluginName}" were written by a newer ClaudeWeb and are read-only here`, {
          code: 'PLUGIN_CONFIG_SCHEMA_NEWER',
          statusCode: 409,
        });
      }
      const values = { ...data.values };
      const secrets = { ...data.secrets };
      const keys: string[] = [];
      for (const [key, value] of Object.entries(checked.values)) {
        const field = schema.fields.find((candidate) => candidate.key === key)!;
        keys.push(key);
        if (field.secret) {
          if (value === null || value === '') delete secrets[key];
          else secrets[key] = value as string;
        } else if (value === null) {
          delete values[key];
        } else {
          values[key] = value;
        }
      }
      // Drop settings the current schema no longer declares.
      for (const key of Object.keys(values)) {
        if (!schema.fields.some((field) => field.key === key && !field.secret)) delete values[key];
      }
      for (const key of Object.keys(secrets)) {
        if (!schema.fields.some((field) => field.key === key && field.secret)) delete secrets[key];
      }
      const next: StoredConfig = { schema: CONFIG_FILE_SCHEMA, revision: data.revision + 1, values, secrets, updatedAt: now() };
      if (Buffer.byteLength(JSON.stringify({ values, secrets })) > CONFIG_SCHEMA_LIMITS.valuesBytes) {
        throw new AppError(`Settings would exceed ${CONFIG_SCHEMA_LIMITS.valuesBytes / 1024} KiB`, { code: 'PLUGIN_CONFIG_QUOTA', statusCode: 413 });
      }
      write(pluginName, next);
      const change = { pluginName, revision: next.revision, keys };
      options.onChange?.(change);
      for (const listener of listeners) {
        try { listener(change); } catch { /* one bad listener must not stop the rest */ }
      }
      const { values: shown, secrets: secretState, missingRequired } = view(schema, next);
      return { schema, values: shown, secrets: secretState, missingRequired, revision: next.revision, updatedAt: next.updatedAt };
    },

    /** Called for every change (the backend event stream forwards the plugin's own). */
    subscribe(listener: (change: PluginConfigChange) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type PluginConfigService = ReturnType<typeof createPluginConfigService>;
