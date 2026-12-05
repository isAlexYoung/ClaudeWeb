export type PluginLogStream = 'stdout' | 'stderr' | 'host' | 'client';
export type PluginLogLevel = 'info' | 'warn' | 'error';

export type PluginLogEntry = {
  seq: number;
  timestamp: number;
  stream: PluginLogStream;
  level: PluginLogLevel;
  text: string;
};

const DEFAULT_MAX_ENTRIES = 1000;
const MAX_LINE_CHARS = 2000;

/**
 * Per-plugin ring buffers for backend output, host lifecycle events, permission
 * denials and frontend errors reported by the browser, shown in Settings > Plugins.
 */
export function createPluginLogService(options: { maxEntries?: number; now?: () => number } = {}) {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const now = options.now ?? (() => Date.now());
  const buffers = new Map<string, PluginLogEntry[]>();
  // Unfinished trailing text per plugin stream, joined with the next chunk.
  const partialLines = new Map<string, string>();
  let seq = 0;

  function push(pluginName: string, stream: PluginLogStream, level: PluginLogLevel, line: string): void {
    const text = line.replace(/\r$/, '');
    if (!text.trim()) return;
    let buffer = buffers.get(pluginName);
    if (!buffer) {
      buffer = [];
      buffers.set(pluginName, buffer);
    }
    seq += 1;
    buffer.push({
      seq,
      timestamp: now(),
      stream,
      level,
      text: text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text,
    });
    if (buffer.length > maxEntries) buffer.splice(0, buffer.length - maxEntries);
  }

  return {
    /** Records one message (split into lines). */
    append(pluginName: string, stream: PluginLogStream, text: string, level: PluginLogLevel = stream === 'stderr' ? 'warn' : 'info'): void {
      for (const line of String(text ?? '').split('\n')) push(pluginName, stream, level, line);
    },

    /** Records a raw output chunk, keeping an unterminated last line until the next chunk. */
    appendChunk(pluginName: string, stream: 'stdout' | 'stderr', chunk: string): void {
      const key = `${pluginName}\u0000${stream}`;
      const combined = (partialLines.get(key) ?? '') + chunk;
      const lines = combined.split('\n');
      const rest = lines.pop() ?? '';
      if (rest.length > MAX_LINE_CHARS) {
        lines.push(rest);
        partialLines.delete(key);
      } else if (rest) {
        partialLines.set(key, rest);
      } else {
        partialLines.delete(key);
      }
      for (const line of lines) push(pluginName, stream, stream === 'stderr' ? 'warn' : 'info', line);
    },

    /** Flushes unterminated output when a process exits. */
    flush(pluginName: string): void {
      for (const stream of ['stdout', 'stderr'] as const) {
        const key = `${pluginName}\u0000${stream}`;
        const rest = partialLines.get(key);
        if (rest) push(pluginName, stream, stream === 'stderr' ? 'warn' : 'info', rest);
        partialLines.delete(key);
      }
    },

    list(pluginName: string, sinceSeq = 0): PluginLogEntry[] {
      const buffer = buffers.get(pluginName) ?? [];
      return buffer.filter((entry) => entry.seq > sinceSeq).map((entry) => ({ ...entry }));
    },

    clear(pluginName: string): void {
      buffers.delete(pluginName);
      for (const key of partialLines.keys()) {
        if (key.startsWith(`${pluginName}\u0000`)) partialLines.delete(key);
      }
    },
  };
}

export type PluginLogService = ReturnType<typeof createPluginLogService>;

/** Shared instance used by the process manager, host API and routes. */
export const pluginLogs = createPluginLogService();
