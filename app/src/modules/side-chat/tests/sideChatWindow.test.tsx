import assert from 'node:assert/strict';

import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { setSideChatMotionOrigin } from '@/modules/side-chat/hooks/useSideChats';
import { SideChatWindow } from '@/modules/side-chat/SideChatWindow';
import type { SideChat } from '@/shared/types';

beforeAll(async () => { await i18n.changeLanguage('zh-CN'); });
const chat: SideChat = {
  id: 'floating-unit-test', parentSessionId: 'main', projectId: 'p1', model: 'opus', effort: 'high', createdAt: '2026-11-18',
  source: { id: 'quote', text: 'selected source', messageKey: 'key', role: 'assistant', kind: 'text', startOffset: 0, timestamp: '2026-11-18' },
  minimized: false, position: { x: 600, y: 500, width: 440, height: 460 }, draft: '', status: 'idle', messages: [],
};

test('a floating chat stays inside the visible viewport when the mobile keyboard reduces its height', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const viewport = Object.assign(new EventTarget(), { width: 390, height: 844, offsetLeft: 0, offsetTop: 0 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  try {
    const view = render(<SideChatWindow chat={chat} modelLabel="Opus 5.5" number={1} active onUpdate={async () => {}} onSend={async () => {}} onStop={async () => {}} onDelete={async () => {}} />);
    const panel = view.getByRole('dialog');
    assert.ok(parseFloat(panel.style.left) + parseFloat(panel.style.width) <= 390);
    act(() => { viewport.height = 360; viewport.dispatchEvent(new Event('resize')); });
    assert.ok(parseFloat(panel.style.top) + parseFloat(panel.style.height) <= 360);
    assert.ok(parseFloat(panel.style.height) >= 160);
  } finally {
    if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor); else Reflect.deleteProperty(window, 'visualViewport');
  }
});

test('failed sends retain the question, X requires confirmation, and the panel has no modal backdrop', async () => {
  const remove = vi.fn(async () => {}), send = vi.fn(async () => { throw new Error('offline'); });
  const view = render(<SideChatWindow chat={chat} modelLabel="Opus 5.5" number={1} active onUpdate={async () => {}} onSend={send} onStop={async () => {}} onDelete={remove} />);
  assert.equal(view.getByRole('dialog').getAttribute('aria-modal'), 'false');
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'keep my question' } });
  fireEvent.click(view.getByRole('button', { name: '发送' }));
  await view.findByRole('alert'); assert.equal((view.getByRole('textbox') as HTMLTextAreaElement).value, 'keep my question');
  assert.equal(send.mock.calls.length, 1);
  fireEvent.click(view.getByRole('button', { name: '删除侧边聊天' }));
  assert.equal(remove.mock.calls.length, 0);
  fireEvent.click(view.getByRole('button', { name: '是' }));
  await waitFor(() => assert.equal(remove.mock.calls.length, 1));
});

test('the composer grows with its draft, shrinks after clearing, and remeasures a restored panel', () => {
  const view = render(<SideChatWindow chat={{ ...chat, id: 'growing-composer', draft: '' }} modelLabel="Opus 5.5" number={1} active onUpdate={async () => {}} onSend={async () => {}} onStop={async () => {}} onDelete={async () => {}} />);
  const input = view.getByRole('textbox') as HTMLTextAreaElement;
  Object.defineProperty(input, 'scrollHeight', { configurable: true, get: () => input.value.includes('\n') ? 96 : 24 });
  fireEvent.change(input, { target: { value: 'one\ntwo\nthree' } });
  assert.equal(input.style.height, '96px');
  fireEvent.change(input, { target: { value: '' } });
  assert.equal(input.style.height, '38px');
  view.rerender(<SideChatWindow chat={{ ...chat, id: 'growing-composer' }} modelLabel="Opus 5.5" number={1} active={false} onUpdate={async () => {}} onSend={async () => {}} onStop={async () => {}} onDelete={async () => {}} />);
  fireEvent.change(input, { target: { value: 'restored\ntext' } });
  view.rerender(<SideChatWindow chat={{ ...chat, id: 'growing-composer' }} modelLabel="Opus 5.5" number={1} active onUpdate={async () => {}} onSend={async () => {}} onStop={async () => {}} onDelete={async () => {}} />);
  assert.equal(input.style.height, '96px');
});

test.each([['first', 'second'], ['first', 'second', 'first']])('late autosave responses preserve newer side-chat typing: %j', async (...values) => {
  vi.useFakeTimers();
  const releases: Array<() => void> = [];
  const onUpdate = () => new Promise<void>(resolve => releases.push(resolve));
  const props = { modelLabel: 'Opus', number: 1, active: true, onUpdate, onSend: async () => {}, onStop: async () => {}, onDelete: async () => {} };
  const id = `draft-order-${values.length}`;
  const view = render(<SideChatWindow {...props} chat={{ ...chat, id, draft: 'seed' }} />);
  const input = view.getByRole('textbox') as HTMLTextAreaElement;
  try {
    for (const value of values) {
      fireEvent.change(input, { target: { value } });
      await act(async () => vi.advanceTimersByTimeAsync(450));
    }
    input.focus(); input.setSelectionRange(2, 2);
    assert.equal(releases.length, values.length);
    for (let i = 0; i < releases.length; i++) {
      await act(async () => releases[i]());
      view.rerender(<SideChatWindow {...props} chat={{ ...chat, id, draft: values[i] }} />);
      assert.equal(input.value, values.at(-1), 'an older saved snapshot must not replace the latest local draft');
      assert.equal(input.selectionStart, 2);
    }
  } finally {
    view.unmount(); localStorage.removeItem(`side-chat-draft:${id}`); vi.useRealTimers();
  }
});

test('side-chat messages render $$ and LaTeX \\(…\\)/\\[…\\] formulas with KaTeX while leaving prices and code literal', () => {
  const view = render(
    <SideChatWindow
      chat={{
        ...chat,
        id: 'latex-math-test',
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: String.raw`我的意思是我只能看到$$A = 3 + 3\gamma + 3\gamma^2 + \cdots$$这种公式`,
          },
          {
            id: 'm2',
            role: 'assistant',
            content: [
              String.raw`行内 \(\gamma = 0.99\)，价格 $5 和 $7，代码 ` + '`\\(x\\)`' + '：',
              '',
              String.raw`\[`,
              String.raw`B = \gamma^2 \times A`,
              String.raw`\]`,
              '',
              '$$',
              String.raw`A = \frac{3}{1 - \gamma}`,
              '$$',
            ].join('\n'),
          },
        ],
      }}
      modelLabel="Opus 5.5"
      number={2}
      active
      onUpdate={async () => {}}
      onSend={async () => {}}
      onStop={async () => {}}
      onDelete={async () => {}}
    />,
  );
  const dialog = view.getByRole('dialog');
  assert.equal(dialog.querySelectorAll('.katex').length, 4, 'expected 2 inline and 2 display formulas');
  assert.equal(dialog.querySelectorAll('.katex-display').length, 2, 'expected both \\[...\\] and $$...$$ display blocks');
  assert.ok(!dialog.textContent?.includes('$$'), 'raw $$ delimiters must not reach the rendered message');
  assert.ok(dialog.textContent?.includes('$5 和 $7'), 'single-dollar prices must stay literal');
  assert.ok(dialog.querySelector('code')?.textContent === String.raw`\(x\)`, 'LaTeX inside code spans must stay literal');
});

test('expanding and minimizing play macOS-style directional motion phases before hiding', () => {
  vi.useFakeTimers();
  try {
    const id = 'motion-phase-test';
    setSideChatMotionOrigin(id, { x: 180, y: 120 });
    const props = { modelLabel: 'Opus 5.5', number: 1, active: true, onUpdate: async () => {}, onSend: async () => {}, onStop: async () => {}, onDelete: async () => {} };
    const view = render(<SideChatWindow {...props} chat={{ ...chat, id, minimized: true }} />);
    const panel = document.querySelector<HTMLElement>('.side-chat-window')!;
    assert.equal(panel.style.display, 'none', 'starts hidden when minimized');

    // Expand: starts opening immediately with directional origin offsets.
    view.rerender(<SideChatWindow {...props} chat={{ ...chat, id, minimized: false }} />);
    assert.notEqual(panel.style.display, 'none');
    assert.equal(panel.dataset.motion, 'opening');
    assert.ok(panel.style.getPropertyValue('--side-chat-origin-x').endsWith('px'));
    assert.ok(panel.style.getPropertyValue('--side-chat-origin-y').endsWith('px'));

    act(() => { vi.advanceTimersByTime(370); });
    assert.equal(panel.dataset.motion, undefined, 'opening settles to open');
    assert.notEqual(panel.style.display, 'none');

    // Minimize: stays visible while shrinking toward anchor, then hides.
    view.rerender(<SideChatWindow {...props} chat={{ ...chat, id, minimized: true }} />);
    assert.equal(panel.dataset.motion, 'minimizing');
    assert.notEqual(panel.style.display, 'none', 'window stays mounted during minimize flight');

    act(() => { vi.advanceTimersByTime(290); });
    assert.equal(panel.dataset.motion, undefined);
    assert.equal(panel.style.display, 'none', 'window hides once minimize animation finishes');
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

test('dragging the header after an external position update starts from the visible position instead of jumping back', () => {
  const onUpdate = vi.fn(async (_patch: Partial<SideChat>) => {});
  const props = { modelLabel: 'Opus 5.5', number: 1, active: true, onUpdate, onSend: async () => {}, onStop: async () => {}, onDelete: async () => {} };
  const initialPos = { x: 100, y: 100, width: 440, height: 460 };
  const movedPos = { x: 520, y: 260, width: 440, height: 460 };
  const view = render(<SideChatWindow {...props} chat={{ ...chat, id: 'drag-sync-test', position: initialPos }} />);
  const panel = view.getByRole('dialog');
  const header = panel.querySelector('header')!;

  // Simulate post-create target positioning moving the panel from default (100, 100) to bottom-right.
  view.rerender(<SideChatWindow {...props} chat={{ ...chat, id: 'drag-sync-test', position: movedPos }} />);
  assert.equal(parseFloat(panel.style.left), 520);
  assert.equal(parseFloat(panel.style.top), 260);

  fireEvent(header, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 600, clientY: 280 }));
  fireEvent(header, new MouseEvent('pointermove', { bubbles: true, button: 0, clientX: 560, clientY: 250 }));
  assert.equal(parseFloat(panel.style.left), 480, 'drag must move smoothly from the updated visible x');
  assert.equal(parseFloat(panel.style.top), 230, 'drag must move smoothly from the updated visible y');
  fireEvent(header, new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 560, clientY: 250 }));

  assert.equal(onUpdate.mock.calls.length, 1);
  assert.deepEqual(onUpdate.mock.calls[0]?.[0], { position: { x: 480, y: 230, width: 440, height: 460 } });
  view.unmount();
});
