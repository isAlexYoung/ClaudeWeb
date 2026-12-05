import type express from 'express';

import type { PluginChatApi } from './plugin-chat-api.service.js';
import { eventForPlugin, type PluginAgentEvent, type PluginEventService } from './plugin-events.service.js';

const KEEPALIVE_MS = 25_000;

function openStream(res: express.Response): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

function writeEvent(res: express.Response, name: string, data: unknown, id?: number): void {
  if (res.writableEnded) return;
  res.write(`${id !== undefined ? `id: ${id}\n` : ''}event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Streams plugin agent events as SSE (`event: agent`), first replaying the stored
 * ones after `since` (or the `Last-Event-ID` header). `grants` is read for every
 * event so a revoked permission takes effect immediately; the stream ends when it
 * returns null (plugin disabled or removed).
 */
export function streamPluginEvents(
  req: express.Request,
  res: express.Response,
  events: PluginEventService,
  grants: () => readonly string[] | null,
  /** Host notices for this plugin (e.g. `config:changed`), sent as `event: host`. */
  hostEvents?: (send: (event: Record<string, unknown>) => void) => () => void,
): void {
  const lastEventId = req.headers['last-event-id'];
  const since = req.query.since ?? (typeof lastEventId === 'string' ? lastEventId : undefined);
  openStream(res);
  const replay = events.replay(since ?? events.latestSeq());
  writeEvent(res, 'ready', { latestSeq: replay.latestSeq, gap: replay.gap });
  const deliver = (event: PluginAgentEvent): boolean => {
    const granted = grants();
    if (!granted) {
      res.end();
      return false;
    }
    const visible = eventForPlugin(event, granted);
    if (visible) writeEvent(res, 'agent', visible, event.type === 'chat:delta' ? undefined : event.seq);
    return true;
  };
  for (const event of replay.events) {
    if (!deliver(event)) return;
  }
  const unsubscribe = events.subscribe((event) => { deliver(event); });
  const unsubscribeHost = hostEvents?.((event) => writeEvent(res, 'host', event)) ?? (() => {});
  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(': keepalive\n\n');
  }, KEEPALIVE_MS);
  keepalive.unref?.();
  const close = () => {
    clearInterval(keepalive);
    unsubscribe();
    unsubscribeHost();
  };
  // `res` closes when the client goes away; `req` may close as soon as its body is read.
  res.on('close', close);
}

/**
 * Runs `claude.query` and streams it as SSE: `event: text` chunks, then
 * `event: done` with the whole reply, or `event: error`. Input errors are
 * answered with a plain JSON error before the stream opens.
 */
export async function streamClaudeQuery(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
  chat: PluginChatApi,
  pluginName: string,
): Promise<void> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  res.on('close', () => { if (!res.writableEnded) stop(); });
  const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
  const iterator = chat.query(pluginName, body, controller);
  let first: IteratorResult<string>;
  try {
    first = await iterator.next();
  } catch (error) {
    next(error);
    return;
  }
  openStream(res);
  let text = '';
  try {
    let current = first;
    while (!current.done) {
      text += current.value;
      writeEvent(res, 'text', { text: current.value });
      current = await iterator.next();
    }
    writeEvent(res, 'done', { text });
  } catch (error) {
    writeEvent(res, 'error', { message: error instanceof Error ? error.message : String(error) });
  } finally {
    res.end();
  }
}
