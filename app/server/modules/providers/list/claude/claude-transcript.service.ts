import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

import { truncateNestedOutput } from '@/shared/message-unification.js';
import type { AnyRecord } from '@/shared/types.js';
import { isClaudeNonTurnMessageRow } from '@/shared/utils.js';

/** Tool images are displayed through the authenticated file route. Avoid
 * retaining both the SDK's image block and the CLI's duplicate file payload.
 * Never apply this to the user's own image attachments or the on-disk file. */
export function compactClaudeToolOutput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactClaudeToolOutput);
  if (value && typeof value === 'object') {
    const record = value as AnyRecord;
    if (record.type === 'image') {
      const metadata = { ...record };
      delete metadata.data;
      delete metadata.base64;
      for (const key of ['source', 'file']) {
        const payload = record[key];
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
        metadata[key] = { ...payload };
        delete metadata[key].data;
        delete metadata[key].base64;
      }
      return truncateNestedOutput(metadata);
    }
  }
  return truncateNestedOutput(value);
}

function parseRow(line: Buffer, sessionId: string): AnyRecord | null {
  let row: AnyRecord;
  try {
    row = JSON.parse(line.toString('utf8'));
  } catch {
    return null;
  }
  if (row?.sessionId !== sessionId || isClaudeNonTurnMessageRow(row)) return null;
  // Compact before retaining a row or stringifying results for the UI.
  if (row.message?.role === 'user' && Array.isArray(row.message.content)) {
    for (const block of row.message.content) {
      if (block?.type === 'tool_result') block.content = compactClaudeToolOutput(block.content);
    }
  }
  if (row.toolUseResult) row.toolUseResult = compactClaudeToolOutput(row.toolUseResult);
  if (row.tool_use_result) row.tool_use_result = compactClaudeToolOutput(row.tool_use_result);
  return row;
}

// Retain one compact prefix for the active large conversation. Normalized
// history has its own cache. Store serialized rows because background-task
// folding mutates rows and must be redone when a notification arrives.
const MIN_FILE_BYTES = 8 * 1024 * 1024;
const MAX_PREFIX_BYTES = 24 * 1024 * 1024;
const EDGE_BYTES = 4096;
type Prefix = {
  path: string;
  sessionId: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  offset: number;
  edges: Buffer;
  rows: string[];
  bytes: number;
};
let recent: Prefix | undefined;

async function readEdges(file: FileHandle, offset: number) {
  const width = Math.min(EDGE_BYTES, offset);
  const edges = Buffer.alloc(2 * width);
  await file.read(edges, 0, width, 0);
  await file.read(edges, width, width, offset - width);
  return edges;
}

/** Claude history and edit-anchor lookup share the append-only JSONL reader.
 * Keep the graph's original file order, including branches and compact stamps.
 * A partial final line can be displayed but is always read again on append. */
export async function readTranscriptRows(path: string, sessionId: string): Promise<AnyRecord[]> {
  const file = await open(path, 'r');
  try {
    const { dev, ino, size, mtimeMs } = await file.stat();
    const previous = recent;
    const reusable = previous && previous.path === path && previous.sessionId === sessionId
      && previous.dev === dev && previous.ino === ino && previous.size <= size
      && (previous.size < size || previous.mtimeMs === mtimeMs)
      && previous.edges.equals(await readEdges(file, previous.offset));
    let offset = reusable ? previous.offset : 0;
    let bytes = reusable ? previous.bytes : 0;
    let prefix = size >= MIN_FILE_BYTES ? (reusable ? previous.rows.slice() : []) : null;
    const rows: AnyRecord[] = prefix?.map(line => JSON.parse(line)) ?? [];

    if (offset < size) {
      const stream = file.createReadStream({ start: offset, end: size - 1, autoClose: false });
      let pieces: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        let start = 0;
        for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
          const part = chunk.subarray(start, end);
          const line = pieces.length ? Buffer.concat([...pieces, part]) : part;
          pieces = [];
          offset += line.length + 1;
          start = end + 1;
          const row = parseRow(line, sessionId);
          if (!row) continue;
          rows.push(row);
          if (prefix) {
            const serialized = JSON.stringify(row);
            bytes += serialized.length * 2 + 64;
            if (bytes <= MAX_PREFIX_BYTES) prefix.push(serialized);
            else prefix = null;
          }
        }
        if (start < chunk.length) pieces.push(chunk.subarray(start));
      }
      if (pieces.length) {
        const last = parseRow(Buffer.concat(pieces), sessionId);
        if (last) rows.push(last);
      }
    }

    if (size >= MIN_FILE_BYTES) {
      recent = prefix && offset ? {
        path, sessionId, dev, ino, size, mtimeMs, offset, bytes, rows: prefix,
        edges: await readEdges(file, offset),
      } : undefined;
    }
    return rows;
  } finally {
    await file.close();
  }
}
