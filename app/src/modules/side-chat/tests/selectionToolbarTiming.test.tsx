import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { SelectionTools } from '@/modules/side-chat/SelectionTools';

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN');
});

type SelectionFixture = {
  container: HTMLDivElement;
  message: HTMLDivElement;
  setRange: (start: number, end: number) => void;
  clearSelection: () => void;
  cleanup: () => void;
};

function createSelectionFixture(text: string): SelectionFixture {
  const container = document.createElement('div');
  const message = document.createElement('div');
  message.dataset.selectionMessage = 'true';
  message.dataset.sourceMessageKey = 'msg-1';
  message.dataset.sourceRole = 'assistant';
  message.dataset.sourceKind = 'text';
  message.dataset.messageTimestamp = '2026-12-16T07:00:00Z';
  message.textContent = text;
  container.append(message);
  document.body.append(container);

  let currentRange: Range | null = null;
  const mockSelection = {
    get isCollapsed() {
      return !currentRange || currentRange.collapsed;
    },
    get rangeCount() {
      return currentRange ? 1 : 0;
    },
    getRangeAt: () => {
      if (!currentRange) throw new Error('No active range');
      return currentRange;
    },
    removeAllRanges: () => {
      currentRange = null;
    },
  } as unknown as Selection;

  const getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue(mockSelection);

  const setRange = (start: number, end: number) => {
    const range = document.createRange();
    const node = message.firstChild!;
    range.setStart(node, start);
    range.setEnd(node, end);
    const rect = new DOMRect(40, 100, 120, 20);
    range.getBoundingClientRect = () => rect;
    range.getClientRects = () => [rect] as unknown as DOMRectList;
    currentRange = range;
  };

  return {
    container,
    message,
    setRange,
    clearSelection: () => { currentRange = null; },
    cleanup: () => {
      getSelectionSpy.mockRestore();
      container.remove();
    },
  };
}

let fixture: SelectionFixture | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  fixture?.cleanup();
  fixture = null;
  vi.useRealTimers();
});

test('selection toolbar stays hidden while pointer-dragging and appears only after pointerup', () => {
  fixture = createSelectionFixture('没有改动，默认用的仍是旧老师。');
  const onQuote = vi.fn();
  const containerRef = { current: fixture.container };

  const view = render(
    <SelectionTools
      parentSessionId={null}
      active
      containerRef={containerRef}
      messages={[]}
      modelOptions={[]}
      model="opus"
      effort="high"
      provider="claude"
      captureContext={async () => ''}
      onQuote={onQuote}
      onReveal={async () => true}
    />,
  );

  // User starts dragging with the primary button and sweeps across text.
  fireEvent.pointerDown(fixture.message, { button: 0 });
  fixture.setRange(0, 4);
  act(() => {
    document.dispatchEvent(new Event('selectionchange'));
    vi.advanceTimersByTime(500);
  });
  assert.equal(Boolean(view.queryByRole('toolbar')), false, 'toolbar must not appear while dragging');

  // User extends the selection further before releasing.
  fixture.setRange(0, 15);
  act(() => {
    document.dispatchEvent(new Event('selectionchange'));
    vi.advanceTimersByTime(500);
  });
  assert.equal(Boolean(view.queryByRole('toolbar')), false, 'toolbar must stay hidden until pointer release');

  // Releasing the mouse shows the toolbar with the final selection.
  act(() => {
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(32);
  });
  assert.ok(view.getByRole('toolbar'), 'toolbar should appear once pointer selection finishes');

  fireEvent.click(view.getByRole('button', { name: '引用' }));
  assert.equal(onQuote.mock.calls.length, 1);
  assert.equal(onQuote.mock.calls[0][0].text, '没有改动，默认用的仍是旧老师。');
});

test('non-pointer selections wait until selection settles or Shift is released, and Escape dismisses', () => {
  fixture = createSelectionFixture('先教会老师转手腕，再重新教 c3');
  const containerRef = { current: fixture.container };

  const view = render(
    <SelectionTools
      parentSessionId={null}
      active
      containerRef={containerRef}
      messages={[]}
      modelOptions={[]}
      model="opus"
      effort="high"
      provider="claude"
      captureContext={async () => ''}
      onQuote={() => undefined}
      onReveal={async () => true}
    />,
  );

  // Keyboard or touch-handle selection keeps changing before settling.
  fixture.setRange(0, 3);
  act(() => {
    document.dispatchEvent(new Event('selectionchange'));
    vi.advanceTimersByTime(100);
  });
  assert.equal(Boolean(view.queryByRole('toolbar')), false, 'toolbar should wait for selection to settle');

  fixture.setRange(0, 8);
  act(() => {
    document.dispatchEvent(new Event('selectionchange'));
    vi.advanceTimersByTime(100);
  });
  assert.equal(Boolean(view.queryByRole('toolbar')), false, 'debounce should reset while selection keeps moving');

  // Releasing Shift commits immediately once the user stops extending.
  act(() => {
    fireEvent.keyUp(document, { key: 'Shift', shiftKey: false });
    vi.advanceTimersByTime(32);
  });
  assert.ok(view.getByRole('toolbar'), 'toolbar should appear after finishing keyboard selection');

  // Escape dismisses the toolbar.
  act(() => {
    fireEvent.keyUp(document, { key: 'Escape' });
  });
  assert.equal(Boolean(view.queryByRole('toolbar')), false, 'Escape should dismiss the toolbar');
});
