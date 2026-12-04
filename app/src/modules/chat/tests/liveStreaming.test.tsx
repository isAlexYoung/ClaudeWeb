import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import { useSessionStore } from '@/modules/chat/hooks/useSessionStore';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import type { NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';

/**
 * The reply and the thinking summary stream in as `stream_delta` events and
 * show as they are written; the complete block that follows takes the
 * preview's place, so nothing is shown twice.
 */

const SID = 'session-1';

function setup() {
  let listener: ((event: ServerEvent) => void) | null = null;
  const store = renderHook(() => useSessionStore());
  const sessionStore: SessionStore = store.result.current;
  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'claude',
    selectedSession: { id: SID } as ProjectSession,
    currentSessionId: SID,
    setTokenBudget: () => {},
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => {},
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    requestLatestMessages: async () => {},
    sessionStore,
  }));
  const dispatch = (event: Record<string, unknown>) => act(() => { listener?.({ sessionId: SID, provider: 'claude', timestamp: new Date().toISOString(), ...event } as ServerEvent); });
  const flush = () => act(() => { vi.advanceTimersByTime(150); });
  const rows = (): NormalizedMessage[] => sessionStore.getMessages(SID);
  return { dispatch, flush, rows };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('live streaming of a reply', () => {
  it('shows the thinking and the reply as they stream, and swaps in the complete blocks', () => {
    const { dispatch, flush, rows } = setup();

    dispatch({ kind: 'stream_delta', blockType: 'thinking', content: 'Weighing the ' });
    dispatch({ kind: 'stream_delta', blockType: 'thinking', content: 'options' });
    flush();
    expect(rows().map((row) => [row.kind, row.content, row.streaming])).toEqual([['thinking', 'Weighing the options', true]]);

    dispatch({ id: 'think-1', kind: 'thinking', content: 'Weighing the options.' });
    expect(rows().map((row) => [row.id, row.kind])).toEqual([['think-1', 'thinking']]);

    dispatch({ kind: 'stream_delta', blockType: 'text', content: 'The answer ' });
    flush();
    dispatch({ kind: 'stream_delta', blockType: 'text', content: 'is 42.' });
    flush();
    expect(rows().at(-1)).toMatchObject({ kind: 'stream_delta', content: 'The answer is 42.' });

    dispatch({ id: 'text-1', kind: 'text', role: 'assistant', content: 'The answer is 42.' });
    dispatch({ kind: 'complete', exitCode: 0 });
    flush();
    expect(rows().map((row) => [row.id, row.kind, row.content])).toEqual([
      ['think-1', 'thinking', 'Weighing the options.'],
      ['text-1', 'text', 'The answer is 42.'],
    ]);
  });

  it('keeps what an interrupted reply had said once the turn ends', () => {
    const { dispatch, flush, rows } = setup();
    dispatch({ kind: 'stream_delta', blockType: 'text', content: 'Half a sen' });
    flush();
    dispatch({ kind: 'complete', exitCode: 0, aborted: true });
    const [row] = rows();
    expect(row).toMatchObject({ kind: 'text', role: 'assistant', content: 'Half a sen' });
    expect(row.id.startsWith('__streaming_')).toBe(false);
  });

  it('a subagent\'s complete text does not take the main reply\'s preview away', () => {
    const { dispatch, flush, rows } = setup();
    dispatch({ kind: 'stream_delta', blockType: 'text', content: 'Main reply' });
    flush();
    dispatch({ id: 'sub-1', kind: 'text', role: 'assistant', content: 'From the agent', parentToolUseId: 'toolu_agent' });
    expect(rows().some((row) => row.kind === 'stream_delta' && row.content === 'Main reply')).toBe(true);
  });

  it('keeps two sessions\' streams apart', () => {
    const { dispatch, flush, rows } = setup();
    dispatch({ kind: 'stream_delta', blockType: 'text', content: 'Mine' });
    dispatch({ kind: 'stream_delta', blockType: 'text', content: 'Theirs', sessionId: 'session-2' });
    flush();
    expect(rows().map((row) => row.content)).toEqual(['Mine']);
  });
});
