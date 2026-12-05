import { AppError } from '@/shared/utils.js';

import {
  compareSemver,
  isValidSemverRange,
  parseSemver,
  semverSatisfies,
} from './plugin-ecosystem-contract.js';
import { FULL_COMMIT_PATTERN, INTEGRITY_PATTERN, parsePluginSource } from './plugin-sources.service.js';

export const PLUGIN_INDEX_FORMAT = 'claudeweb-plugin-index/1';

const MAX_INDEXES = 10;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 1000;
const FETCH_TIMEOUT_MS = 15_000;
const CACHE_MS = 10 * 60 * 1000;
const PLUGIN_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** A text in one language, or by language code (`{ "en": "...", "zh-CN": "..." }`). */
export type LocalizedText = string | Record<string, string>;

export type PluginIndexEntry = {
  name: string;
  displayName: LocalizedText;
  description: LocalizedText;
  icon: string | null;
  source: string;
  /** A folder inside the source repository, for repositories that hold several plugins. */
  directory: string | null;
  version: string;
  minPluginApi: number;
  permissions: string[];
  tags: string[];
  author: string | null;
  homepage: string | null;
  dependencies: Record<string, string>;
  /** Git sources: the full commit to install. Fetched at it and checked on arrival. */
  commit: string | null;
  /** npm sources: the package's digest (npm's `dist.integrity`), checked before unpacking. */
  integrity: string | null;
};

export type PluginIndexListing = {
  indexes: Array<{ url: string; name: string | null; ok: boolean; error: string | null; fetchedAt: number | null; count: number }>;
  plugins: Array<PluginIndexEntry & {
    indexUrl: string;
    installedVersion: string | null;
    updateAvailable: boolean;
    compatible: boolean;
    /** Dependencies that are not installed in a fitting version, and whether an index offers them. */
    missingDependencies: Array<{ name: string; range: string; available: boolean }>;
    /** The entry names a commit or digest, so what installs is what the index author published. */
    pinned: boolean;
  }>;
};

type IndexDependencies = {
  readUrls(): string[];
  saveUrls(urls: string[]): void;
  listInstalled(): Array<{ name: string; version?: string }>;
  hostApiVersion: number;
  fetch?: typeof fetch;
  now?: () => number;
};

type CachedIndex = { at: number; name: string | null; entries: PluginIndexEntry[] | null; error: string | null };

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function localized(value: unknown, max: number): LocalizedText | null {
  if (typeof value === 'string') return value.slice(0, max);
  if (isRecord(value)) {
    const result: Record<string, string> = {};
    for (const [language, text] of Object.entries(value)) {
      if (/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(language) && typeof text === 'string') result[language] = text.slice(0, max);
    }
    return Object.keys(result).length ? result : null;
  }
  return null;
}

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Index URLs are https, or http on this machine (for trying an index out). */
export function normalizeIndexUrl(input: unknown): string {
  const text = typeof input === 'string' ? input.trim() : '';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new AppError('Enter the full URL of a plugin index (https://…)', { code: 'INVALID_PLUGIN_INDEX_URL', statusCode: 400 });
  }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) {
    throw new AppError('A plugin index must be served over https', { code: 'INVALID_PLUGIN_INDEX_URL', statusCode: 400 });
  }
  if (url.username || url.password) {
    throw new AppError('A plugin index URL must not contain credentials', { code: 'INVALID_PLUGIN_INDEX_URL', statusCode: 400 });
  }
  return url.href;
}

/** One index entry, or null when it is unusable (it is then left out, not fatal for the index). */
export function normalizeIndexEntry(raw: unknown): PluginIndexEntry | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== 'string' || !PLUGIN_NAME_PATTERN.test(raw.name)) return null;
  if (typeof raw.source !== 'string' || !parseSemver(raw.version)) return null;
  let kind: string;
  try {
    kind = parsePluginSource(raw.source, { directory: raw.directory }).kind;
  } catch {
    return null;
  }
  // A pin that is malformed, or of the wrong kind for the source, drops the entry rather
  // than quietly installing it unpinned.
  let commit: string | null = null;
  let integrity: string | null = null;
  if (raw.commit !== undefined && raw.commit !== null) {
    if (kind !== 'git' || typeof raw.commit !== 'string' || !FULL_COMMIT_PATTERN.test(raw.commit.toLowerCase())) return null;
    commit = raw.commit.toLowerCase();
  }
  if (raw.integrity !== undefined && raw.integrity !== null) {
    if (kind !== 'npm' || typeof raw.integrity !== 'string' || !INTEGRITY_PATTERN.test(raw.integrity)) return null;
    integrity = raw.integrity;
  }
  const dependencies: Record<string, string> = {};
  if (isRecord(raw.dependencies)) {
    for (const [name, range] of Object.entries(raw.dependencies)) {
      if (PLUGIN_NAME_PATTERN.test(name) && isValidSemverRange(range)) dependencies[name] = range;
    }
  }
  const icon = typeof raw.icon === 'string' && raw.icon.length <= 1000
    ? (httpsUrl(raw.icon) ?? (/^[A-Za-z][A-Za-z0-9]{1,40}$/.test(raw.icon) ? raw.icon : null))
    : null;
  return {
    name: raw.name,
    displayName: localized(raw.displayName, 100) ?? raw.name,
    description: localized(raw.description, 500) ?? '',
    icon,
    source: raw.source.trim(),
    directory: typeof raw.directory === 'string' && raw.directory ? raw.directory : null,
    version: String(raw.version),
    minPluginApi: Number.isInteger(raw.minPluginApi) && (raw.minPluginApi as number) > 0 ? raw.minPluginApi as number : 1,
    permissions: Array.isArray(raw.permissions) ? raw.permissions.filter((item): item is string => typeof item === 'string').slice(0, 32) : [],
    tags: Array.isArray(raw.tags) ? raw.tags.filter((item): item is string => typeof item === 'string' && TAG_PATTERN.test(item)).slice(0, 10) : [],
    author: typeof raw.author === 'string' ? raw.author.slice(0, 100) : null,
    homepage: httpsUrl(raw.homepage),
    dependencies,
    commit,
    integrity,
  };
}

/** Parses an index document; throws with a reason the user can act on. */
export function parsePluginIndex(document: unknown): { name: string | null; entries: PluginIndexEntry[] } {
  if (!isRecord(document) || document.format !== PLUGIN_INDEX_FORMAT) {
    throw new Error(`not a plugin index (expected "format": "${PLUGIN_INDEX_FORMAT}")`);
  }
  if (!Array.isArray(document.plugins)) throw new Error('the index has no "plugins" list');
  const entries: PluginIndexEntry[] = [];
  for (const raw of document.plugins.slice(0, MAX_ENTRIES)) {
    const entry = normalizeIndexEntry(raw);
    if (entry && !entries.some((existing) => existing.name === entry.name)) entries.push(entry);
  }
  return { name: typeof document.name === 'string' ? document.name.slice(0, 100) : null, entries };
}

/**
 * Plugin indexes the user added (Settings > Extensions > Discover). ClaudeWeb
 * ships none; each index is a JSON document in its own format
 * (`claudeweb-plugin-index/1`). Fetched by the server, cached for ten minutes.
 */
export function createPluginIndexService(dependencies: IndexDependencies) {
  const fetchImpl = dependencies.fetch ?? globalThis.fetch;
  const now = dependencies.now ?? (() => Date.now());
  const cache = new Map<string, CachedIndex>();

  async function load(url: string, refresh: boolean): Promise<CachedIndex> {
    const cached = cache.get(url);
    if (cached && !refresh && now() - cached.at < CACHE_MS) return cached;
    let result: CachedIndex;
    try {
      const response = await fetchImpl(url, { headers: { accept: 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const declared = Number(response.headers.get('content-length') ?? 0);
      if (declared > MAX_INDEX_BYTES) throw new Error('the index is larger than 2 MiB');
      const text = await response.text();
      if (Buffer.byteLength(text) > MAX_INDEX_BYTES) throw new Error('the index is larger than 2 MiB');
      let document: unknown;
      try { document = JSON.parse(text); } catch { throw new Error('the index is not valid JSON'); }
      const parsed = parsePluginIndex(document);
      result = { at: now(), name: parsed.name, entries: parsed.entries, error: null };
    } catch (error) {
      const reason = error instanceof Error ? (error.name === 'TimeoutError' ? 'timed out' : error.message) : String(error);
      // Keep showing the last good copy when a refresh fails.
      result = { at: now(), name: cached?.name ?? null, entries: cached?.entries ?? null, error: reason };
    }
    cache.set(url, result);
    return result;
  }

  return {
    urls: () => dependencies.readUrls(),

    /** Adds an index after checking that it loads. */
    async add(input: unknown) {
      const url = normalizeIndexUrl(input);
      const urls = dependencies.readUrls();
      if (urls.includes(url)) return { url, added: false };
      if (urls.length >= MAX_INDEXES) {
        throw new AppError(`At most ${MAX_INDEXES} plugin indexes can be added`, { code: 'PLUGIN_INDEX_LIMIT', statusCode: 400 });
      }
      const loaded = await load(url, true);
      if (!loaded.entries) {
        throw new AppError(`Could not load the plugin index: ${loaded.error}`, { code: 'PLUGIN_INDEX_UNAVAILABLE', statusCode: 422 });
      }
      dependencies.saveUrls([...urls, url]);
      return { url, added: true };
    },

    remove(input: unknown) {
      const url = typeof input === 'string' ? input.trim() : '';
      const urls = dependencies.readUrls();
      dependencies.saveUrls(urls.filter((item) => item !== url));
      cache.delete(url);
      return { url, removed: urls.includes(url) };
    },

    async list(options: { refresh?: boolean } = {}): Promise<PluginIndexListing> {
      const urls = dependencies.readUrls();
      const loaded = await Promise.all(urls.map(async (url) => ({ url, data: await load(url, options.refresh === true) })));
      const installed = dependencies.listInstalled();
      const offered = new Map<string, { entry: PluginIndexEntry; indexUrl: string }>();
      for (const { url, data } of loaded) {
        for (const entry of data.entries ?? []) {
          // The first index that lists a plugin wins, in the order the user added them.
          if (!offered.has(entry.name)) offered.set(entry.name, { entry, indexUrl: url });
        }
      }
      const plugins = [...offered.values()].map(({ entry, indexUrl }) => {
        const current = installed.find((plugin) => plugin.name === entry.name);
        const installedVersion = current ? current.version ?? '0.0.0' : null;
        const missingDependencies = Object.entries(entry.dependencies)
          .filter(([name, range]) => {
            const plugin = installed.find((candidate) => candidate.name === name);
            return !plugin || !semverSatisfies(plugin.version ?? '0.0.0', range);
          })
          .map(([name, range]) => ({ name, range, available: offered.has(name) }));
        return {
          ...entry,
          indexUrl,
          installedVersion,
          updateAvailable: installedVersion !== null && compareSemver(entry.version, installedVersion) > 0,
          compatible: entry.minPluginApi <= dependencies.hostApiVersion,
          missingDependencies,
          pinned: entry.commit !== null || entry.integrity !== null,
        };
      });
      return {
        indexes: loaded.map(({ url, data }) => ({
          url,
          name: data.name,
          ok: data.error === null,
          error: data.error,
          fetchedAt: data.entries ? data.at : null,
          count: data.entries?.length ?? 0,
        })),
        plugins,
      };
    },

    /**
     * Where a missing dependency can be installed from: the first added index whose
     * entry for `name` fits `range` and this host. Never throws; indexes that do not
     * load are skipped.
     */
    async offer(name: string, range: string): Promise<{ indexUrl: string; version: string } | null> {
      for (const url of dependencies.readUrls()) {
        const data = await load(url, false);
        const entry = data.entries?.find((candidate) => candidate.name === name);
        if (!entry) continue;
        if (!semverSatisfies(entry.version, range) || entry.minPluginApi > dependencies.hostApiVersion) continue;
        return { indexUrl: url, version: entry.version };
      }
      return null;
    },

    /** The entry for `name` (from `indexUrl` when given), loading indexes as needed. */
    async find(name: string, indexUrl?: string) {
      const urls = indexUrl ? dependencies.readUrls().filter((url) => url === indexUrl) : dependencies.readUrls();
      for (const url of urls) {
        const data = await load(url, false);
        const entry = data.entries?.find((candidate) => candidate.name === name);
        if (entry) return { entry, indexUrl: url };
      }
      throw new AppError(`No added plugin index lists "${name}"`, { code: 'PLUGIN_INDEX_ENTRY_NOT_FOUND', statusCode: 404 });
    },
  };
}

export type PluginIndexService = ReturnType<typeof createPluginIndexService>;
