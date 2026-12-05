import express from 'express';

import { AppError } from '@/shared/utils.js';

import type { PluginChatApi } from './plugin-chat-api.service.js';
import type { PluginConfigService } from './plugin-config.service.js';
import { eventForPlugin, type PluginEventService } from './plugin-events.service.js';
import type { PluginLogService } from './plugin-logs.service.js';
import type { PluginNotificationService } from './plugin-notifications.service.js';
import type { PluginServiceBroker } from './plugin-services.service.js';
import { streamClaudeQuery, streamPluginEvents } from './plugin-sse.js';
import type { PluginStorageService } from './plugin-storage.service.js';

export type PluginAccess = {
  enabled: boolean;
  declared: string[];
  granted: string[];
  pending: string[];
};

type PluginHostApiDependencies = {
  resolveToken(token: unknown): string | null;
  getPluginAccess(pluginName: string): PluginAccess | null;
  storage: PluginStorageService;
  logs: PluginLogService;
  hostInfo(): { version: string; apiVersion: number; capabilities: string[] };
  /** Sessions, chat and `claude.query` (absent in tests that only cover storage). */
  chat?: PluginChatApi;
  events?: PluginEventService;
  /** Settings (`configSchema`) and services between plugins (API v3, Phase D). */
  config?: PluginConfigService;
  services?: PluginServiceBroker;
  /** Notifications through the user's channels (`notifications` permission). */
  notifications?: PluginNotificationService;
};

type PluginHostRequest = express.Request & { pluginName?: string; pluginAccess?: PluginAccess };

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isLocalConnection(req: express.Request): boolean {
  const remote = req.socket.remoteAddress ?? '';
  const local = req.socket.localAddress ?? '';
  // A backend reaching the host through the machine's own LAN address arrives from that same address.
  return LOOPBACK_ADDRESSES.has(remote) || (remote !== '' && remote === local);
}

function readToken(req: express.Request): string | null {
  const authorization = req.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    return authorization.slice('Bearer '.length).trim();
  }
  const header = req.headers['x-claudeweb-plugin-token'];
  return typeof header === 'string' ? header.trim() : null;
}

function wildcardPath(req: express.Request): string {
  return ((req.params as Record<string, string>)['0'] ?? '').trim();
}

/**
 * Host API for plugin backends (`CLAUDEWEB_HOST_URL` + `/api/plugin-host/v1/*`).
 * Authenticated by the per-plugin CLAUDEWEB_PLUGIN_TOKEN, never by a user's
 * login token, and only reachable from the server machine itself. Each
 * endpoint checks the permission the user granted to that plugin.
 */
export function createPluginHostApiRouter(dependencies: PluginHostApiDependencies): express.Router {
  const router = express.Router();

  router.use((req: PluginHostRequest, _res, next) => {
    if (!isLocalConnection(req)) {
      next(new AppError('The plugin host API only accepts connections from this server', { code: 'PLUGIN_HOST_LOCAL_ONLY', statusCode: 403 }));
      return;
    }
    const pluginName = dependencies.resolveToken(readToken(req));
    if (!pluginName) {
      next(new AppError('Missing or invalid plugin token', { code: 'PLUGIN_TOKEN_INVALID', statusCode: 401 }));
      return;
    }
    const access = dependencies.getPluginAccess(pluginName);
    if (!access || !access.enabled) {
      next(new AppError('Plugin is disabled', { code: 'PLUGIN_DISABLED', statusCode: 403 }));
      return;
    }
    req.pluginName = pluginName;
    req.pluginAccess = access;
    next();
  });

  const requirePermission = (permission: string) => (req: PluginHostRequest, _res: express.Response, next: express.NextFunction) => {
    if (req.pluginAccess?.granted.includes(permission)) {
      next();
      return;
    }
    dependencies.logs.append(
      req.pluginName ?? 'unknown',
      'host',
      `Denied ${req.method} ${req.originalUrl.split('?')[0]}: permission "${permission}" has not been granted`,
      'warn',
    );
    next(new AppError(`Permission "${permission}" has not been granted to this plugin`, {
      code: 'PLUGIN_PERMISSION_DENIED',
      statusCode: 403,
      details: { permission },
    }));
  };

  const respond = (operation: (req: PluginHostRequest) => unknown) =>
    (req: PluginHostRequest, res: express.Response, next: express.NextFunction) => {
      try { res.json(operation(req)); } catch (error) { next(error); }
    };

  router.get('/v1/info', respond((req) => {
    const info = dependencies.hostInfo();
    return {
      pluginName: req.pluginName,
      hostVersion: info.version,
      apiVersion: info.apiVersion,
      capabilities: info.capabilities,
      permissions: {
        declared: req.pluginAccess!.declared,
        granted: req.pluginAccess!.granted,
        pending: req.pluginAccess!.pending,
      },
    };
  }));

  router.get('/v1/storage', requirePermission('storage:server'), respond((req) => dependencies.storage.list(req.pluginName!)));
  router.get('/v1/storage/*', requirePermission('storage:server'), respond((req) => dependencies.storage.get(req.pluginName!, wildcardPath(req))));
  router.put('/v1/storage/*', requirePermission('storage:server'), respond((req) => dependencies.storage.set(
    req.pluginName!,
    wildcardPath(req),
    req.body?.value,
    { ifRevision: req.body?.ifRevision },
  )));
  router.delete('/v1/storage/*', requirePermission('storage:server'), respond((req) => dependencies.storage.delete(
    req.pluginName!,
    wildcardPath(req),
    { ifRevision: req.query.ifRevision },
  )));

  const respondAsync = (operation: (req: PluginHostRequest) => Promise<unknown>) =>
    (req: PluginHostRequest, res: express.Response, next: express.NextFunction) => {
      operation(req).then((result) => res.json(result), next);
    };

  const { chat, events, config, services, notifications } = dependencies;
  if (notifications) {
    router.post('/v1/notifications', requirePermission('notifications'), respond((req) => notifications.send(req.pluginName!, req.body)));
  }
  if (config) {
    // A plugin's own settings, secrets included; no permission needed.
    router.get('/v1/config', respond((req) => config.getForBackend(req.pluginName!)));
    router.put('/v1/config', respond((req) => {
      config.update(req.pluginName!, req.body?.values);
      return config.getForBackend(req.pluginName!);
    }));
  }
  if (services) {
    router.get('/v1/services/:service', respond((req) => services.describe(String(req.params.service ?? ''))));
    router.post('/v1/services/:service/:method', respondAsync((req) => services.call(
      req.pluginName!,
      String(req.params.service ?? ''),
      String(req.params.method ?? ''),
      req.body?.args,
    )));
  }
  if (chat) {
    const routeParam = (req: express.Request, name: string) => String((req.params as Record<string, string>)[name] ?? '');
    const body = (req: express.Request) => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
    router.get('/v1/sessions', requirePermission('sessions:read'), respond((req) => chat.listSessions(req.query as Record<string, unknown>)));
    router.get('/v1/sessions/:sessionId', requirePermission('sessions:read'), respond((req) => chat.getSession(routeParam(req, 'sessionId'))));
    router.get('/v1/sessions/:sessionId/messages', requirePermission('chat:read'), respondAsync((req) => chat.getMessages(
      routeParam(req, 'sessionId'),
      req.query as Record<string, unknown>,
    )));
    router.post('/v1/chat/send', requirePermission('chat:write'), respond((req) => chat.send(req.pluginName!, body(req))));
    router.post('/v1/chat/create', requirePermission('chat:write'), respond((req) => chat.create(req.pluginName!, body(req))));
    router.post('/v1/chat/:sessionId/abort', requirePermission('chat:write'), respondAsync((req) => chat.abort(req.pluginName!, routeParam(req, 'sessionId'))));
    router.post('/v1/claude/query', requirePermission('claude:query'), (req: PluginHostRequest, res, next) => {
      void streamClaudeQuery(req, res, next, chat, req.pluginName!);
    });
  }
  if (events) {
    // Every enabled plugin may follow events; what it sees depends on its grants (see eventForPlugin).
    router.get('/v1/events', (req: PluginHostRequest, res) => {
      const pluginName = req.pluginName!;
      streamPluginEvents(req, res, events, () => {
        const access = dependencies.getPluginAccess(pluginName);
        return access?.enabled ? access.granted : null;
      }, config
        // The plugin's own settings changes arrive on the same stream (`event: host`).
        ? (send) => config.subscribe((change) => {
          if (change.pluginName === pluginName) send({ type: 'config:changed', revision: change.revision, keys: change.keys });
        })
        : undefined);
    });
    router.get('/v1/events/replay', respond((req) => {
      const replay = events.replay(req.query.since ?? 0);
      return { ...replay, events: replay.events.map((event) => eventForPlugin(event, req.pluginAccess!.granted)).filter(Boolean) };
    }));
  }

  router.use((_req, _res, next) => {
    next(new AppError('Unknown plugin host API endpoint', { code: 'PLUGIN_HOST_NOT_FOUND', statusCode: 404 }));
  });

  return router;
}
