import type { Server as HttpServer } from 'node:http';

import { WebSocket, WebSocketServer, type VerifyClientCallbackSync } from 'ws';

import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { verifyWebSocketClient } from '@/modules/websocket/services/websocket-auth.service.js';
import { handlePluginWsProxy } from '@/modules/websocket/services/plugin-websocket-proxy.service.js';
import { handleShellConnection } from '@/modules/websocket/services/shell-websocket.service.js';
import { handleDesktopNotificationsConnection } from '@/modules/notifications/index.js';
import { handleCmcpConnection } from '@/modules/cmcp/index.js';
import type { AuthenticatedWebSocketRequest } from '@/shared/types.js';

type WebSocketServerDependencies = {
  verifyClient: Parameters<typeof verifyWebSocketClient>[1];
  chat: Parameters<typeof handleChatConnection>[2];
  shell: Parameters<typeof handleShellConnection>[1];
  getPluginPort: Parameters<typeof handlePluginWsProxy>[2];
  /** The browser panel's picture connection, relayed to the server's browser. */
  browser?: { relay: (ws: WebSocket, url: URL) => void };
  /** ClaudeDesktop's independent display, authenticated exactly like the browser. */
  desktop?: { relay: (ws: WebSocket, url: URL) => void };
  /** Authenticated realtime voice-to-text WebSocket proxy. */
  voice?: { handleConnection: (ws: WebSocket) => void };
  /** Whether a login session still counts as signed in; its connections close when not. */
  sessionAlive?: (sessionId: string) => boolean;
  /** Tracks open authenticated sockets so disconnected sessions expire quickly. */
  trackSessionConnection?: (sessionId: string) => () => void;
};

// How often open connections check that their device is still signed in.
const SESSION_CHECK_MS = 15_000;

/**
 * Used by this module's websocket gateway to keep active transports alive and
 * close half-open connections so their route-specific clients can reconnect.
 */
export function attachWebSocketHeartbeat(
  ws: WebSocket,
  intervalMs = 30_000,
  scheduler = {
    setInterval,
    clearInterval,
  },
): () => void {
  let isAlive = true;
  let stopped = false;

  const markAlive = () => {
    isAlive = true;
  };

  const stopHeartbeat = () => {
    if (stopped) {
      return;
    }

    stopped = true;
    scheduler.clearInterval(heartbeat);
    ws.off('pong', markAlive);
    ws.off('close', stopHeartbeat);
    ws.off('error', stopHeartbeat);
  };

  ws.on('pong', markAlive);
  ws.on('close', stopHeartbeat);
  ws.on('error', stopHeartbeat);

  const heartbeat = scheduler.setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }

    // A socket that did not answer the previous ping is half-open from the
    // server's perspective. Terminating it emits close and lets clients resume.
    if (!isAlive) {
      stopHeartbeat();
      ws.terminate();
      return;
    }

    isAlive = false;
    try {
      ws.ping();
    } catch {
      stopHeartbeat();
      ws.terminate();
    }
  }, intervalMs);

  return stopHeartbeat;
}

/**
 * Creates and wires the server-wide websocket gateway used for chat, shell, and
 * plugin proxy routes. Exported through the websocket module for server startup.
 */
export function createWebSocketServer(
  server: HttpServer,
  dependencies: WebSocketServerDependencies
): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    verifyClient: ((
      info: Parameters<VerifyClientCallbackSync<AuthenticatedWebSocketRequest>>[0]
    ) => verifyWebSocketClient(info, dependencies.verifyClient)),
  });

  wss.on('connection', (ws, request) => {
    const incomingRequest = request as AuthenticatedWebSocketRequest;
    const url = incomingRequest.url ?? '/';
    const pathname = new URL(url, 'http://localhost').pathname;

    const isKnownPath =
      pathname === '/cmcp-ws'
      || pathname === '/shell'
      || pathname === '/ws'
      || pathname === '/desktop-notifications'
      || (pathname === '/browser-ws' && Boolean(dependencies.browser))
      || (pathname === '/claude-desktop-ws' && Boolean(dependencies.desktop))
      || (pathname === '/voice-ws' && Boolean(dependencies.voice))
      || pathname.startsWith('/plugin-ws/');

    if (!isKnownPath) {
      console.log('[WARN] Unknown WebSocket path:', pathname);
      ws.close();
      return;
    }

    attachWebSocketHeartbeat(ws);

    // A device signed out elsewhere (or by a new password) loses its open
    // connections within a few seconds instead of at its next reconnect.
    // Tracking live sockets also lets disconnected sessions expire after 3 minutes.
    const sessionId = incomingRequest.user?.sessionId;
    if (typeof sessionId === 'string') {
      const releaseConnection = dependencies.trackSessionConnection?.(sessionId);
      if (releaseConnection) {
        if (ws.readyState === WebSocket.CLOSED) {
          releaseConnection();
        } else {
          ws.once('close', releaseConnection);
        }
      }

      const sessionAlive = dependencies.sessionAlive;
      if (sessionAlive) {
        const timer = setInterval(() => {
          if (!sessionAlive(sessionId)) {
            clearInterval(timer);
            ws.close(4401, 'Signed out');
          }
        }, SESSION_CHECK_MS);
        timer.unref?.();
        ws.once('close', () => clearInterval(timer));
      }
    }

    if (pathname === '/cmcp-ws') {
      const params = new URL(url, 'http://localhost').searchParams;
      const route = params.get('route');
      handleCmcpConnection(ws, typeof sessionId === 'string' ? sessionId : undefined,
        params.get('paired') === '1' && (route === 'web' || route === 'ssh') ? route : null);
      return;
    }

    if (pathname === '/shell') {
      handleShellConnection(ws, dependencies.shell);
      return;
    }

    if (pathname === '/ws') {
      handleChatConnection(ws, incomingRequest, dependencies.chat);
      return;
    }

    if (pathname === '/desktop-notifications') {
      handleDesktopNotificationsConnection(ws, incomingRequest);
      return;
    }

    if (pathname === '/browser-ws' && dependencies.browser) {
      dependencies.browser.relay(ws, new URL(url, 'http://localhost'));
      return;
    }

    if (pathname === '/claude-desktop-ws' && dependencies.desktop) {
      dependencies.desktop.relay(ws, new URL(url, 'http://localhost'));
      return;
    }

    if (pathname === '/voice-ws' && dependencies.voice) {
      dependencies.voice.handleConnection(ws);
      return;
    }

    if (pathname.startsWith('/plugin-ws/')) {
      handlePluginWsProxy(ws, pathname, dependencies.getPluginPort);
      return;
    }
  });

  return wss;
}
