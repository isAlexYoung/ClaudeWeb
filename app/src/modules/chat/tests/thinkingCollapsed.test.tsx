import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';

import '@/modules/i18n';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage, DiffLine } from '@/shared/types';

const createDiff = (): DiffLine[] => [];

const thinking = (isStreaming: boolean): ChatMessage => ({
  type: 'assistant',
  content: 'Weighing the two options.',
  timestamp: '2026-12-04T10:00:00.000Z',
  isThinking: true,
  isStreaming,
});

// Rendered the way the response process renders it: actions hidden, thinking shown.
const contentState = (container: HTMLElement) =>
  container.querySelector('[data-quote-kind="thinking"]')?.getAttribute('data-state');

const renderThinking = (isStreaming: boolean) => (
  <UiPreferencesProvider>
    <MessageComponent
      message={thinking(isStreaming)}
      prevMessage={null}
      createDiff={createDiff}
      provider="claude"
      showThinking
      hideAssistantActions
    />
  </UiPreferencesProvider>
);

test('thinking starts collapsed, also while it streams', () => {
  const view = render(renderThinking(true));
  const trigger = screen.getByRole('button');
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(contentState(view.container)).toBe('closed');

  view.rerender(renderThinking(false));
  expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false');
  expect(contentState(view.container)).toBe('closed');
});

test('thinking the user opened while it streamed stays open when it finishes', async () => {
  const view = render(renderThinking(true));
  fireEvent.click(screen.getByRole('button'));
  expect(contentState(view.container)).toBe('open');

  view.rerender(renderThinking(false));
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('true');
  expect(contentState(view.container)).toBe('open');
});
