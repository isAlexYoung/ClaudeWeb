import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import type { ProviderRuntimeWriter } from '@/shared/types.js';

const SESSION_ID = 'robot-session-1';

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    frames: Array<Record<string, unknown>>;
    send: (data: string) => void;
  };
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Record<string, unknown>);
  return socket;
}

async function withIsolatedDatabase(runTest: (dir: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'chat-multi-client-sync-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    sessionsDb.createAppSession(SESSION_ID, 'claude', tempDirectory);
    await runTest(tempDirectory);
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    chatRunRegistry.setRetentionGuard(() => false);
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 40); });

test('an external chat.send streams user prompt, thinking and orange-dot status to watching and sidebar browser tabs', async () => {
  await withIsolatedDatabase(async () => {
    let finishRun: () => void = () => {};
    let capturedWriter: ProviderRuntimeWriter | null = null;

    const runtime = {
      hasRuntime: () => true,
      hasBackgroundWork: () => false,
      getPendingApprovalsForSession: () => [],
      abort: async () => true,
      stopBackgroundTask: async () => false,
      resolveToolApproval: () => {},
      run: async (_provider: string, _command: string, _options: Record<string, unknown>, writer: ProviderRuntimeWriter) => {
        capturedWriter = writer;
        writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'native-1', blockType: 'thinking', content: '规划机器人网页结构...' });
        writer.send({ kind: 'thinking', provider: 'claude', sessionId: 'native-1', content: '规划机器人网页结构，先建 index.html。' });
        await new Promise<void>((resolve) => { finishRun = resolve; });
        writer.send({ kind: 'text', provider: 'claude', sessionId: 'native-1', role: 'assistant', content: '已生成机器人介绍网页。' });
        writer.send({ kind: 'complete', provider: 'claude', sessionId: 'native-1', exitCode: 0 });
      },
    };

    // Browser tab 1 is already viewing SESSION_ID while idle.
    const watchingTab = createFakeSocket();
    handleChatConnection(watchingTab as never, { user: { id: 1 } } as never, { runtime: runtime as never });
    watchingTab.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: SESSION_ID, lastSeq: 0 }] }));

    // Browser tab 2 is on another page (sidebar only, not subscribed to SESSION_ID).
    const sidebarTab = createFakeSocket();
    handleChatConnection(sidebarTab as never, { user: { id: 1 } } as never, { runtime: runtime as never });

    // CMCP local-agent bridge connects on /ws and sends a turn with announceUserMessage.
    const cmcpSocket = createFakeSocket();
    handleChatConnection(cmcpSocket as never, { user: { id: 1 } } as never, { runtime: runtime as never });
    await settle();

    watchingTab.frames.length = 0;
    sidebarTab.frames.length = 0;

    cmcpSocket.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: SESSION_ID,
      content: '开发一个机器人介绍网页',
      announceUserMessage: true,
    }));
    await settle();

    // 1. Sidebar tab immediately sees session_upserted with isProcessing: true (orange dot).
    assert.ok(
      sidebarTab.frames.some((frame) => frame.kind === 'session_upserted' && frame.sessionId === SESSION_ID && frame.isProcessing === true),
      'sidebar tab must receive immediate isProcessing: true upsert',
    );

    // 2. Watching tab immediately receives turn_resumed, announced user prompt, and live thinking stream.
    assert.ok(watchingTab.frames.some((frame) => frame.kind === 'turn_resumed' && frame.sessionId === SESSION_ID));
    assert.ok(watchingTab.frames.some((frame) => frame.kind === 'text' && frame.role === 'user' && frame.content === '开发一个机器人介绍网页'));
    assert.ok(watchingTab.frames.some((frame) => frame.kind === 'stream_delta' && frame.blockType === 'thinking'));
    assert.ok(watchingTab.frames.some((frame) => frame.kind === 'thinking' && String(frame.content).includes('index.html')));

    // 3. CMCP socket also receives the exact same live thinking stream.
    assert.ok(cmcpSocket.frames.some((frame) => frame.kind === 'thinking' && String(frame.content).includes('index.html')));

    // 4. Late-joining browser tab clicking the orange-dot row replays the prompt and thinking from seq 0.
    const lateTab = createFakeSocket();
    handleChatConnection(lateTab as never, { user: { id: 1 } } as never, { runtime: runtime as never });
    lateTab.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: SESSION_ID, lastSeq: 0 }] }));
    await settle();

    assert.equal(lateTab.frames[0]?.kind, 'chat_subscribed');
    assert.equal(lateTab.frames[0]?.isProcessing, true);
    assert.ok(lateTab.frames.some((frame) => frame.kind === 'text' && frame.role === 'user' && frame.content === '开发一个机器人介绍网页'));
    assert.ok(lateTab.frames.some((frame) => frame.kind === 'thinking'));

    // 5. Completing the run streams final reply + complete to all watchers and clears the sidebar orange dot.
    assert.ok(capturedWriter);
    finishRun();
    await settle();

    assert.ok(lateTab.frames.some((frame) => frame.kind === 'text' && frame.role === 'assistant'));
    assert.ok(lateTab.frames.some((frame) => frame.kind === 'complete'));
    assert.ok(
      sidebarTab.frames.some((frame) => frame.kind === 'session_upserted' && frame.sessionId === SESSION_ID && frame.isProcessing === false),
      'sidebar tab must receive isProcessing: false once the run finishes',
    );
  });
});

test('a browser chat.send announces the user prompt to other watching tabs and replay buffer without echoing to the sender', async () => {
  await withIsolatedDatabase(async () => {
    let finishRun: () => void = () => {};
    const runtime = {
      hasRuntime: () => true,
      hasBackgroundWork: () => false,
      getPendingApprovalsForSession: () => [],
      abort: async () => true,
      stopBackgroundTask: async () => false,
      resolveToolApproval: () => {},
      run: async (_provider: string, _command: string, _options: Record<string, unknown>, writer: ProviderRuntimeWriter) => {
        writer.send({ kind: 'thinking', provider: 'claude', sessionId: 'native-2', content: 'Planning the report folder.' });
        await new Promise<void>((resolve) => { finishRun = resolve; });
        writer.send({ kind: 'text', provider: 'claude', sessionId: 'native-2', role: 'assistant', content: '报告已整理完成。' });
        writer.send({ kind: 'complete', provider: 'claude', sessionId: 'native-2', exitCode: 0 });
      },
    };

    // Desktop tab is already watching SESSION_ID while idle.
    const desktopTab = createFakeSocket();
    handleChatConnection(desktopTab as never, { user: { id: 1 } } as never, { runtime: runtime as never });
    desktopTab.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: SESSION_ID, lastSeq: 0 }] }));

    // Phone tab sends a normal browser `chat.send` (no `announceUserMessage` flag).
    const phoneTab = createFakeSocket();
    handleChatConnection(phoneTab as never, { user: { id: 1 } } as never, { runtime: runtime as never });
    await settle();

    desktopTab.frames.length = 0;
    phoneTab.frames.length = 0;

    phoneTab.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: SESSION_ID,
      content: '生成500字实验报告',
    }));
    await settle();

    // Desktop watcher receives the phone's user prompt BEFORE the turn's thinking block,
    // so the new turn splits cleanly from the previous assistant reply.
    const userFrameIndex = desktopTab.frames.findIndex(
      (frame) => frame.kind === 'text' && frame.role === 'user' && frame.content === '生成500字实验报告',
    );
    const thinkingFrameIndex = desktopTab.frames.findIndex((frame) => frame.kind === 'thinking');
    assert.ok(userFrameIndex >= 0, 'desktop watcher must receive the phone user prompt');
    assert.ok(thinkingFrameIndex > userFrameIndex, 'user prompt must arrive before thinking');
    assert.ok(String(desktopTab.frames[userFrameIndex]?.id ?? '').startsWith('local_detached_'));

    // The originating phone tab already drew its optimistic bubble, so it must NOT get a duplicate echo.
    assert.equal(
      phoneTab.frames.some((frame) => frame.kind === 'text' && frame.role === 'user'),
      false,
      'sender socket must not receive its own announced user echo',
    );
    assert.ok(phoneTab.frames.some((frame) => frame.kind === 'thinking'));

    // A late-joining tab subscribing mid-run still replays the user prompt from the run buffer.
    const lateTab = createFakeSocket();
    handleChatConnection(lateTab as never, { user: { id: 1 } } as never, { runtime: runtime as never });
    lateTab.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: SESSION_ID, lastSeq: 0 }] }));
    await settle();

    assert.ok(lateTab.frames.some((frame) => frame.kind === 'text' && frame.role === 'user' && frame.content === '生成500字实验报告'));
    assert.ok(lateTab.frames.some((frame) => frame.kind === 'thinking'));

    finishRun();
    await settle();
  });
});
