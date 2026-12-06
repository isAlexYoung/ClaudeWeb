import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { useProjectsState as UseProjectsStateFn } from '@/modules/project-workspace/hooks/useProjectsState';
import type { Project, ProjectSession } from '@/shared/types';

const projectsResponse = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    projects: () => projectsResponse(),
    projectTaskmaster: () => Promise.resolve({ ok: false }),
    sessionDetails: () => Promise.resolve({ ok: false }),
    projectSessions: () => Promise.resolve({ ok: false }),
  },
}));

vi.mock('@/shared/context/WorkspaceExperienceContext', () => ({
  useWorkspaceExperience: () => ({ home: false, homeRequest: 0, chatSessionIds: [], enterProject: () => {}, enterSession: () => {} }),
}));

const buildProject = (sessions: ProjectSession[]): Project => ({
  projectId: 'project-robot',
  path: '/workspace/Robot',
  fullPath: '/workspace/Robot',
  displayName: 'Robot',
  isStarred: false,
  sessions,
  sessionMeta: { hasMore: false, total: sessions.length },
});

type ServerEventListener = (event: Record<string, unknown>) => void;
const listeners = new Set<ServerEventListener>();
const emit = (event: Record<string, unknown>) => {
  for (const listener of listeners) {
    listener(event);
  }
};

let useProjectsState: typeof UseProjectsStateFn;

beforeEach(async () => {
  listeners.clear();
  projectsResponse.mockReset();
  localStorage.clear();
  ({ useProjectsState } = await import('@/modules/project-workspace/hooks/useProjectsState'));
});

afterEach(() => {
  vi.clearAllMocks();
});

test('session_upserted with isProcessing toggles the sidebar orange running indicator without navigating away', async () => {
  projectsResponse.mockResolvedValue({ ok: true, json: async () => [buildProject([])] });

  const navigate = vi.fn();
  const markSessionProcessing = vi.fn();
  const markSessionIdle = vi.fn();
  const subscribe = (listener: ServerEventListener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  const { result } = renderHook(() => useProjectsState({
    navigate,
    subscribe: subscribe as never,
    isMobile: false,
    isSessionProcessing: () => false,
    markSessionProcessing,
    markSessionIdle,
  }));

  await waitFor(() => {
    assert.equal(result.current.projects.length, 1);
  });

  act(() => {
    emit({
      kind: 'session_upserted',
      sessionId: 'robot-live-1',
      providerSessionId: null,
      provider: 'claude',
      isProcessing: true,
      session: {
        id: 'robot-live-1',
        summary: '开发一个机器人介绍网页',
        messageCount: 0,
        lastActivity: '2026-12-06T08:00:00.000Z',
      },
      project: {
        projectId: 'project-robot',
        path: '/workspace/Robot',
        fullPath: '/workspace/Robot',
        displayName: 'Robot',
        isStarred: false,
      },
      timestamp: '2026-12-06T08:00:00.000Z',
    });
  });

  assert.equal(markSessionProcessing.mock.calls.length, 1);
  assert.equal(markSessionProcessing.mock.calls[0]?.[0], 'robot-live-1');
  assert.equal(navigate.mock.calls.length, 0);
  assert.equal(result.current.projects[0]?.sessions?.[0]?.id, 'robot-live-1');

  act(() => {
    emit({
      kind: 'session_upserted',
      sessionId: 'robot-live-1',
      providerSessionId: 'native-1',
      provider: 'claude',
      isProcessing: false,
      session: {
        id: 'robot-live-1',
        summary: '开发一个机器人介绍网页',
        messageCount: 2,
        lastActivity: '2026-12-06T08:01:00.000Z',
      },
      project: {
        projectId: 'project-robot',
        path: '/workspace/Robot',
        fullPath: '/workspace/Robot',
        displayName: 'Robot',
        isStarred: false,
      },
      timestamp: '2026-12-06T08:01:00.000Z',
    });
  });

  assert.equal(markSessionIdle.mock.calls.length, 1);
  assert.equal(markSessionIdle.mock.calls[0]?.[0], 'robot-live-1');
});
