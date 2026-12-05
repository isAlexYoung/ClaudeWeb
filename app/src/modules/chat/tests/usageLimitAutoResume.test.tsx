import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import type { ChatMessage, Project, ProjectSession, ScheduledMessage } from '@/shared/types';

/**
 * The usage-limit card's "continue after the reset" box starts ticked: when the
 * conversation ends on a limit whose reset is still ahead, ChatInterface
 * schedules the continue message itself, once, and never again for a reset that
 * already had one (a box the user unticked leaves a cancelled message behind).
 */

const RESUME_OPTION = 'resumeAfterUsageLimit';

const harness = vi.hoisted(() => ({
  sessionId: 'session-a',
  chatMessages: [] as ChatMessage[],
  scheduledMessages: [] as ScheduledMessage[],
  loaded: true,
  schedule: vi.fn(async (_input: unknown) => true),
}));

vi.mock('@/modules/chat/composer/useScheduledMessages', () => ({
  useScheduledMessages: () => ({
    scheduledMessages: harness.scheduledMessages,
    loaded: harness.loaded,
    schedule: harness.schedule,
    cancel: async () => {},
  }),
}));
vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({ subscribe: () => () => {} }),
}));
vi.mock('@/shared/context/SessionProtectionContext', () => ({
  useProcessingSessions: () => new Map(),
  useSessionProtectionActions: () => ({
    markSessionProcessing: () => {},
    markSessionIdle: () => {},
    markSessionBackground: () => {},
    getSessionActivity: () => null,
  }),
}));
vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({ tasksEnabled: false, isTaskMasterInstalled: false }),
  useComposerTaskMenu: () => ({ menu: null, setupDialog: null }),
}));
vi.mock('@/modules/side-chat', () => ({ SelectionTools: () => null, QuoteDrafts: () => null, useTextQuotes: () => ({ quotes: [], addQuote: () => {}, removeQuotes: () => {} }) }));
vi.mock('@/modules/command-palette', () => ({ usePaletteOpsRegister: () => {} }));
vi.mock('@/modules/chat/hooks/useChatProviderState', () => ({
  useChatProviderState: () => ({ provider: 'claude', pendingPermissionRequests: [] }),
}));
vi.mock('@/modules/chat/hooks/useChatSessionState', () => ({
  useChatSessionState: () => ({
    chatMessages: harness.chatMessages,
    currentSessionId: harness.sessionId,
    setCurrentSessionId: () => {},
    requestLatestMessages: async () => {},
  }),
}));
vi.mock('@/modules/chat/hooks/useChatRealtimeHandlers', () => ({ useChatRealtimeHandlers: () => {} }));
vi.mock('@/modules/chat/hooks/useChatComposerState', () => ({
  useChatComposerState: () => ({
    input: '',
    attachedFiles: [],
    setInput: () => {},
    textareaRef: { current: null },
    getRootProps: () => ({}),
    handleAttachmentFiles: () => {},
  }),
}));
vi.mock('@/modules/chat/hooks/useSessionStore', () => ({ useSessionStore: () => ({}) }));
vi.mock('@/modules/chat/transcript/ChatMessagesPane', () => ({ default: () => null }));
vi.mock('@/modules/chat/transcript/ChatTurnNavigator', () => ({ default: () => null }));
vi.mock('@/modules/chat/composer/ChatComposer', () => ({ default: () => null }));
vi.mock('@/modules/chat/modals/CommandResultModal', () => ({ default: () => null }));
vi.mock('@/shared/context/WorkspaceExperienceContext', () => ({ useWorkspaceExperience: () => ({ home: false, mode: 'project', setContextUsage: () => {} }) }));
vi.mock('@/shared/context/UiPreferencesContext', () => ({ useUiPreferences: () => ({ chatMcpEnabled: false }) }));

const { default: ChatInterface } = await import('@/modules/chat/ChatInterface');

const project: Project = { projectId: 'p1', displayName: 'repo', fullPath: '/work/repo', path: '/work/repo' };

/** A whole-second reset, written the way older CLIs did, so the instant is exact. */
function limitRow(resetsAtMs: number, type: 'assistant' | 'error' = 'assistant'): ChatMessage {
  return { type, content: `Claude AI usage limit reached|${Math.floor(resetsAtMs / 1000)}`, timestamp: new Date().toISOString() };
}

function inTwoHours(): number {
  return Math.floor((Date.now() + 2 * 3600_000) / 1000) * 1000;
}

function show(sessionId: string) {
  harness.sessionId = sessionId;
  const session: ProjectSession = { id: sessionId, provider: 'claude' };
  return render(<ChatInterface isActive selectedProject={project} selectedSession={session} ws={null} sendMessage={() => {}} />);
}

beforeEach(() => {
  harness.schedule.mockClear();
  harness.chatMessages = [];
  harness.scheduledMessages = [];
  harness.loaded = true;
});

test('a conversation that ends on a limit schedules the continue message for a minute after the reset, once', () => {
  const resetsAt = inTwoHours();
  harness.chatMessages = [{ type: 'user', content: 'Do the thing', timestamp: new Date().toISOString() }, limitRow(resetsAt)];

  const view = show('session-ends-on-limit');
  view.rerender(<ChatInterface isActive selectedProject={project} selectedSession={{ id: 'session-ends-on-limit', provider: 'claude' }} ws={null} sendMessage={() => {}} />);

  assert.equal(harness.schedule.mock.calls.length, 1);
  const input = harness.schedule.mock.calls[0][0] as { scheduledFor: Date; options: Record<string, unknown> };
  assert.equal(input.scheduledFor.getTime(), resetsAt + 60_000);
  assert.equal(input.options[RESUME_OPTION], new Date(resetsAt).toISOString());
});

test('nothing is scheduled before the scheduled list is known, or when the reset already had a message (an unticked box)', () => {
  const resetsAt = inTwoHours();
  harness.chatMessages = [limitRow(resetsAt)];

  harness.loaded = false;
  show('session-not-loaded');
  assert.equal(harness.schedule.mock.calls.length, 0);

  harness.loaded = true;
  harness.scheduledMessages = [{
    id: 'm1',
    sessionId: 'session-unticked',
    content: 'continue',
    options: { [RESUME_OPTION]: new Date(resetsAt).toISOString() },
    scheduledFor: new Date(resetsAt + 60_000).toISOString(),
    status: 'cancelled',
    failureReason: null,
    createdAt: new Date().toISOString(),
  }];
  show('session-unticked');
  assert.equal(harness.schedule.mock.calls.length, 0);
});

test('nothing is scheduled once the conversation has moved on, or for a reset that has passed', () => {
  harness.chatMessages = [limitRow(inTwoHours()), { type: 'user', content: 'never mind', timestamp: new Date().toISOString() }];
  show('session-moved-on');
  assert.equal(harness.schedule.mock.calls.length, 0);

  harness.chatMessages = [limitRow(Date.now() - 3600_000)];
  show('session-reset-passed');
  assert.equal(harness.schedule.mock.calls.length, 0);
});
