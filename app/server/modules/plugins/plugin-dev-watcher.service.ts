import fs from 'node:fs';
import path from 'node:path';

export type DevReloadScope = 'frontend' | 'server' | 'manifest';

type WatchedPlugin = {
  dir: string;
  watchers: fs.FSWatcher[];
  timer: ReturnType<typeof setTimeout> | null;
  changed: Set<string>;
};

type DevWatcherOptions = {
  debounceMs?: number;
  /** Reads the plugin's current manifest fields used to classify a change. */
  readManifest: (pluginName: string) => { entry?: string | null; server?: string | null } | null;
  onReload: (pluginName: string, scopes: DevReloadScope[], files: string[]) => void;
  onError?: (pluginName: string, message: string) => void;
};

const IGNORED_SEGMENTS = new Set(['node_modules', '.git']);

function toPosix(relativePath: string): string {
  return relativePath.split(path.sep).join('/');
}

/** Decides what a set of changed files (relative POSIX paths) needs reloaded. */
export function classifyDevChanges(
  files: string[],
  manifest: { entry?: string | null; server?: string | null } | null,
): DevReloadScope[] {
  const scopes = new Set<DevReloadScope>();
  const server = manifest?.server ? toPosix(manifest.server).replace(/^\.\//, '') : null;
  for (const file of files) {
    if (file === 'manifest.json') {
      scopes.add('manifest');
      scopes.add('frontend');
      if (server) scopes.add('server');
    } else if (server && file === server) {
      scopes.add('server');
    } else {
      scopes.add('frontend');
    }
  }
  return [...scopes];
}

function isIgnored(relativePath: string): boolean {
  if (!relativePath || relativePath.startsWith('..')) return true;
  const segments = toPosix(relativePath).split('/');
  if (segments.some((segment) => IGNORED_SEGMENTS.has(segment))) return true;
  const base = segments[segments.length - 1] ?? '';
  // Editor swap/backup files and temp files from atomic writes.
  return base.startsWith('.#') || base.endsWith('~') || base.endsWith('.swp') || base.endsWith('.tmp');
}

/**
 * Watches developer-mode plugin directories and reports debounced reloads:
 * a frontend change re-imports the plugin in open browsers, a change to the
 * backend file restarts the backend, a manifest change does both.
 */
export function createPluginDevWatcher(options: DevWatcherOptions) {
  const debounceMs = options.debounceMs ?? 250;
  const watched = new Map<string, WatchedPlugin>();

  function flush(pluginName: string): void {
    const record = watched.get(pluginName);
    if (!record) return;
    record.timer = null;
    const files = [...record.changed];
    record.changed.clear();
    if (files.length === 0) return;
    const scopes = classifyDevChanges(files, options.readManifest(pluginName));
    if (scopes.length > 0) options.onReload(pluginName, scopes, files);
  }

  function noteChange(pluginName: string, relativePath: string): void {
    const record = watched.get(pluginName);
    if (!record || isIgnored(relativePath)) return;
    record.changed.add(toPosix(relativePath));
    if (record.timer) clearTimeout(record.timer);
    record.timer = setTimeout(() => flush(pluginName), debounceMs);
  }

  function openWatchers(pluginName: string, dir: string): fs.FSWatcher[] {
    const listener = (base: string) => (_event: string, filename: string | Buffer | null) => {
      if (!filename) return;
      const name = typeof filename === 'string' ? filename : filename.toString();
      noteChange(pluginName, path.join(base, name));
    };
    try {
      const watcher = fs.watch(dir, { recursive: true }, listener(''));
      watcher.on('error', (error) => options.onError?.(pluginName, `File watcher stopped: ${error.message}`));
      return [watcher];
    } catch {
      // Recursive watching is unavailable: watch the root and its first-level folders.
      const watchers: fs.FSWatcher[] = [];
      const folders = [''];
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory() && !IGNORED_SEGMENTS.has(entry.name)) folders.push(entry.name);
        }
      } catch { /* the root alone */ }
      for (const folder of folders) {
        try {
          const watcher = fs.watch(path.join(dir, folder), listener(folder));
          watcher.on('error', () => { /* folder removed */ });
          watchers.push(watcher);
        } catch { /* skip unreadable folder */ }
      }
      return watchers;
    }
  }

  return {
    watch(pluginName: string, dir: string): void {
      const existing = watched.get(pluginName);
      if (existing?.dir === dir) return;
      if (existing) this.unwatch(pluginName);
      const record: WatchedPlugin = { dir, watchers: [], timer: null, changed: new Set() };
      watched.set(pluginName, record);
      record.watchers = openWatchers(pluginName, dir);
      if (record.watchers.length === 0) options.onError?.(pluginName, `Could not watch ${dir} for changes`);
    },

    unwatch(pluginName: string): void {
      const record = watched.get(pluginName);
      if (!record) return;
      if (record.timer) clearTimeout(record.timer);
      for (const watcher of record.watchers) {
        try { watcher.close(); } catch { /* already closed */ }
      }
      watched.delete(pluginName);
    },

    /** Matches the watched set to the current development plugins. */
    sync(devPlugins: Array<{ name: string; dir: string }>): void {
      const wanted = new Map(devPlugins.map((plugin) => [plugin.name, plugin.dir]));
      for (const name of [...watched.keys()]) {
        if (wanted.get(name) !== watched.get(name)?.dir) this.unwatch(name);
      }
      for (const [name, dir] of wanted) this.watch(name, dir);
    },

    watchedNames(): string[] {
      return [...watched.keys()];
    },

    closeAll(): void {
      for (const name of [...watched.keys()]) this.unwatch(name);
    },
  };
}

export type PluginDevWatcher = ReturnType<typeof createPluginDevWatcher>;
