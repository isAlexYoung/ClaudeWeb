import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { WebSocket } from 'ws';

import { attachWebSocketHeartbeat, createWebSocketServer } from '@/modules/websocket/services/websocket-server.service.js';

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    pingCount: number;
    terminateCount: number;
    ping: () => void;
    terminate: () => void;
  };
  socket.readyState = WebSocket.OPEN;
  socket.pingCount = 0;
  socket.terminateCount = 0;
  socket.ping = () => {
    socket.pingCount += 1;
  };
  socket.terminate = () => {
    socket.terminateCount += 1;
  };
  return socket;
}

function createScheduler() {
  let callback: (() => void) | null = null;
  let wasCleared = false;

  return {
    setInterval(nextCallback: () => void) {
      callback = nextCallback;
      return 1 as unknown as NodeJS.Timeout;
    },
    clearInterval() {
      wasCleared = true;
    },
    tick() {
      callback?.();
    },
    cleared() {
      return wasCleared;
    },
  };
}

test('heartbeat terminates an open socket that does not answer its ping', () => {
  const socket = createFakeSocket();
  const scheduler = createScheduler();
  attachWebSocketHeartbeat(socket as never, 30_000, scheduler);

  scheduler.tick();
  assert.equal(socket.pingCount, 1);
  assert.equal(socket.terminateCount, 0);

  scheduler.tick();
  assert.equal(socket.terminateCount, 1);
  assert.equal(scheduler.cleared(), true);
});

test('heartbeat keeps responsive sockets open and stops after close', () => {
  const socket = createFakeSocket();
  const scheduler = createScheduler();
  attachWebSocketHeartbeat(socket as never, 30_000, scheduler);

  scheduler.tick();
  socket.emit('pong');
  scheduler.tick();

  assert.equal(socket.pingCount, 2);
  assert.equal(socket.terminateCount, 0);

  socket.emit('close');
  assert.equal(scheduler.cleared(), true);
});

test('websocket gateway tracks authenticated session connections and releases them on close', async () => {
  const events: string[] = [];
  const server = http.createServer();
  const wss = createWebSocketServer(server, {
    verifyClient: {
      authenticateWebSocket: () => ({ id: 1, userId: 1, username: 'claudeweb', sessionId: 'session-ws-1' }),
    },
    chat: { runtime: {} as never },
    shell: { resolveProviderSessionId: () => null },
    getPluginPort: () => null,
    browser: { relay: () => undefined },
    trackSessionConnection: (sessionId) => {
      events.push(`connect:${sessionId}`);
      return () => {
        events.push(`disconnect:${sessionId}`);
      };
    },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    // Unknown paths are rejected without counting as an active session connection.
    const unknownClient = new WebSocket(`ws://127.0.0.1:${port}/unknown-ws?token=t`);
    await new Promise<void>((resolve) => unknownClient.once('close', () => resolve()));
    assert.deepEqual(events, []);

    // Known authenticated routes register on connect and release on close.
    const client = new WebSocket(`ws://127.0.0.1:${port}/browser-ws?token=t`);
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => resolve());
      client.once('error', reject);
    });
    // Allow the server-side connection callback to complete.
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(events, ['connect:session-ws-1']);

    client.close();
    await new Promise<void>((resolve) => client.once('close', () => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(events, ['connect:session-ws-1', 'disconnect:session-ws-1']);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
