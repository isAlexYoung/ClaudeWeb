import assert from 'node:assert/strict';

import { createRef } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import { MarkdownWorkspaceContext } from '@/modules/chat/context/MarkdownWorkspaceContext';
import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import LoadAllMessagesOverlay from '@/modules/chat/transcript/LoadAllMessagesOverlay';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage } from '@/shared/types';

/**
 * Scrolling up prepends older history to the first turn on screen. That turn
 * must stay the same DOM: when its key followed its first message, every page
 * remounted it, collapsing a response the user had opened, turning its rows
 * back into estimated placeholders and dropping the scroll anchor.
 */

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const user = (second: number, content: string): ChatMessage => ({ id: `u${second}`, type: 'user', content, timestamp: at(second) });
const tool = (second: number): ChatMessage => ({
  id: `t${second}`,
  type: 'assistant',
  content: '',
  timestamp: at(second),
  isToolUse: true,
  toolName: 'Bash',
  toolInput: JSON.stringify({ command: `echo ${second}` }),
});
const answer = (second: number, content: string): ChatMessage => ({ id: `a${second}`, type: 'assistant', content, timestamp: at(second) });

// A long turn (question 1 with many tool calls) followed by a short one.
const fullHistory: ChatMessage[] = [
  user(1, 'Question one'),
  ...Array.from({ length: 12 }, (_, index) => tool(2 + index)),
  answer(20, 'Answer one'),
  user(21, 'Question two'),
  answer(22, 'Answer two'),
];

const noop = () => undefined;
const stable = {
  scrollContainerRef: createRef<HTMLDivElement>(),
  textareaRef: createRef<HTMLTextAreaElement>(),
  selectedSession: { id: 'session-1' },
  selectedProject: { projectId: 'project-1', name: 'repo', path: '/repo' },
  providerModels: {},
  providerModelCatalog: {},
  providerModelActions: {},
  onGrantToolPermission: () => ({ success: true }),
};

/* eslint-disable @typescript-eslint/no-explicit-any */
const pane = (chatMessages: ChatMessage[], hasMoreMessages: boolean,
  cards: { outputFiles?: ReadonlySet<string>; showChangeSummary?: boolean; isProcessing?: boolean; activity?: { startedAt: number; canInterrupt: boolean } } = {}) => (
  <UiPreferencesProvider>
    <MarkdownWorkspaceContext.Provider value={{ projectId: stable.selectedProject.projectId, manageOutputCards: true }}>
    <ChatMessagesPane
      {...({
        ...stable,
        ...cards,
        createDiff: createCachedDiffCalculator(),
        onWheel: noop,
        onTouchMove: noop,
        isLoadingSessionMessages: false,
        chatMessages,
        currentSessionId: 'session-1',
        provider: 'claude',
        setProvider: noop,
        setProviderModel: noop,
        providerModelsLoading: false,
        tasksEnabled: false,
        isTaskMasterInstalled: false,
        onShowAllTasks: null,
        setInput: noop,
        isLoadingMoreMessages: false,
        hasMoreMessages,
        totalMessages: fullHistory.length,
        sessionMessagesCount: chatMessages.length,
        visibleMessageCount: 1000,
        visibleMessages: chatMessages,
        loadEarlierMessages: noop,
        revealMessage: noop,
        sendMessage: noop,
        loadAllMessages: noop,
        allMessagesLoaded: !hasMoreMessages,
        isLoadingAllMessages: false,
        loadAllJustFinished: false,
        showLoadAllOverlay: false,
        showRawParameters: false,
        showThinking: false,
      } as any)}
    />
    </MarkdownWorkspaceContext.Provider>
  </UiPreferencesProvider>
);
/* eslint-enable @typescript-eslint/no-explicit-any */

const sectionWith = (container: HTMLElement, text: string) => [...container.querySelectorAll('section.workspace-response-turn')]
  .find((section) => section.textContent?.includes(text));

test('one completed turn can show both cards, either one alone, or neither', () => {
  const messages = [
    user(1, 'Make a PDF'),
    { ...tool(2), toolName: 'Edit', toolInput: JSON.stringify({ file_path: '/repo/make.py', old_string: 'a', new_string: 'b' }),
      toolResult: { content: 'ok', isError: false } },
    answer(3, 'Done. [PDF](result.pdf)'),
  ];
  const files = new Set(['make.py', 'result.pdf']);
  const { container, rerender } = render(pane(messages, false));
  for (const showChangeSummary of [true, false]) {
    for (const outputFiles of [files, undefined]) {
      rerender(pane(messages, false, { showChangeSummary, outputFiles }));
      assert.equal(container.querySelectorAll('button[title="result.pdf"]').length, outputFiles ? 1 : 0);
      assert.equal(container.querySelectorAll('a[title="result.pdf"]').length, 0);
      assert.equal(container.querySelectorAll('a[href="result.pdf"]').length, 1);
      assert.equal(container.querySelectorAll('.workspace-change-card').length, showChangeSummary ? 1 : 0);
    }
  }
});

test('viewed images stay in the process between tool rows in live and completed responses', () => {
  const read = (i: number): ChatMessage => ({ ...tool(i), toolName: 'Read',
    toolInput: { file_path: '/tmp/' + i + '.png' }, toolResult: { isError: false } });
  const messages = [user(1, 'inspect'), tool(2), tool(3), read(4), read(5), answer(6, 'progress'), tool(7), read(8)];
  const view = render(pane(messages, false, { isProcessing: true }));
  const verify = () => {
    const process = view.container.querySelector<HTMLDetailsElement>('details.workspace-response-process');
    assert.ok(process?.open);
    const buttons = [...process.querySelectorAll('.workspace-tool-toggle')];
    assert.equal(buttons.length, 4);
    assert.deepEqual(buttons.map(button => button.getAttribute('aria-expanded')), ['false', 'true', 'false', 'true']);
    assert.equal(process.querySelectorAll('button[title^="/tmp/"]').length, 3);
    assert.equal(view.container.querySelectorAll('button[title^="/tmp/"]').length, 3);
    assert.ok(buttons[1].compareDocumentPosition(view.getByText('progress')) & Node.DOCUMENT_POSITION_FOLLOWING);
  };
  verify();
  view.rerender(pane([...messages, answer(9, 'final')], false));
  verify();
  assert.equal(view.getByText('final').closest('details'), null);
});

test('the live timer stays with the process when the assistant starts its final reply', () => {
  const options = { isProcessing: true, activity: { startedAt: Date.now() - 65_000, canInterrupt: true } };
  const messages = [user(1, 'please run'), tool(2)];
  const view = render(pane(messages, false, options));
  const timer = () => view.container.querySelector('.workspace-response-process > summary .tabular-nums');
  assert.match(timer()?.textContent || '', /1.*5/);
  assert.equal(view.container.querySelector('.chat-activity-enter'), null);
  view.rerender(pane([...messages, answer(3, 'what happened')], false, options));
  assert.match(timer()?.textContent || '', /1.*5/);
});

test('loading older history keeps the first turn mounted and its opened response open', () => {
  // Only the tail is loaded: the long turn starts part-way through its tool calls.
  const tail = fullHistory.slice(8);
  const { container, rerender } = render(pane(tail, true));

  const section = sectionWith(container, 'Answer one');
  assert.ok(section, 'the partly loaded turn is on screen');
  const details = section.querySelector('details.workspace-response-process') as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event('toggle'));

  // The older page arrives: the same turn gains its question and earlier calls.
  rerender(pane(fullHistory, false));

  const after = sectionWith(container, 'Answer one');
  // Compared as a boolean: a failing assert.equal tries to print a diff of two DOM trees.
  assert.ok(after === section, 'the turn is the same element, not a remount');
  if (!after) return;
  assert.ok(after.textContent?.includes('Question one'), 'the prepended question joined the turn');
  const process = after.querySelector<HTMLDetailsElement>('details.workspace-response-process');
  assert.equal(process?.open, true, 'the opened response stays open');
});

test('the load-all prompt keeps its place in the layout while hidden, so showing it moves nothing', () => {
  const props = { isLoadingAllMessages: false, loadAllJustFinished: false, totalMessages: 10, onLoadAllMessages: noop };
  const { container, rerender } = render(<LoadAllMessagesOverlay {...props} showLoadAllOverlay={false} />);
  const holder = container.firstElementChild as HTMLElement;
  assert.ok(holder?.classList.contains('h-0'), 'a zero-height holder is always rendered');
  assert.equal(holder.querySelector('button'), null);

  rerender(<LoadAllMessagesOverlay {...props} showLoadAllOverlay />);
  assert.ok(container.firstElementChild === holder, 'the same holder');
  assert.ok(holder.querySelector('button'), 'the prompt is drawn inside it');
});
