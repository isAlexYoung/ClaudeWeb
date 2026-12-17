import assert from 'node:assert/strict';

import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { SelectionTools } from '@/modules/side-chat/SelectionTools';
import {
  collectRangeHighlightRects,
  mergeHighlightRects,
  normalizeSourceMarkers,
} from '@/modules/side-chat/utils/selectionAnchor';
import type { SideChat } from '@/shared/types';

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN');
});

const cleanupNodes: HTMLElement[] = [];
const originalGetClientRectsDescriptor = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');

afterEach(() => {
  while (cleanupNodes.length > 0) cleanupNodes.pop()?.remove();
  if (originalGetClientRectsDescriptor) {
    Object.defineProperty(Range.prototype, 'getClientRects', originalGetClientRectsDescriptor);
  } else {
    Reflect.deleteProperty(Range.prototype, 'getClientRects');
  }
  vi.restoreAllMocks();
});

function mountHtml(html: string): HTMLDivElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  cleanupNodes.push(root);
  return root;
}

function mockTextNodeRects(map: Map<Text, DOMRect[]>) {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range) {
      if (this.startContainer.nodeType === Node.TEXT_NODE && this.startContainer === this.endContainer) {
        const hit = map.get(this.startContainer as Text);
        if (hit) return hit as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    },
  });
}

test('block wrappers (p, li) are excluded and only actual trimmed text rects are underlined', () => {
  const root = mountHtml(
    '<div class="prose"><p>策略大约能看到 1/(1-γ) 步远：   </p><ul><li>0.99 → 100 步 → 2 秒</li></ul></div>',
  );
  // Even if block containers report wide 700px boxes, collectRangeHighlightRects must ignore them.
  const p = root.querySelector('p')!;
  const li = root.querySelector('li')!;
  p.getBoundingClientRect = () => new DOMRect(0, 10, 700, 24);
  li.getBoundingClientRect = () => new DOMRect(0, 42, 700, 24);

  const pText = p.firstChild as Text;
  const liText = li.firstChild as Text;
  mockTextNodeRects(
    new Map([
      [pText, [new DOMRect(20, 12, 210, 20)]],
      [liText, [new DOMRect(36, 44, 165, 20)]],
    ]),
  );

  const range = document.createRange();
  range.selectNodeContents(root.firstElementChild!);
  const rects = collectRangeHighlightRects(range);

  assert.equal(rects.length, 2);
  assert.deepEqual(
    rects.map((r) => ({ left: r.left, width: r.width, bottom: r.bottom })),
    [
      { left: 20, width: 210, bottom: 32 },
      { left: 36, width: 165, bottom: 64 },
    ],
  );
});

test('KaTeX fraction + superscript formula is underlined once as a single line without marking numerator or superscript separately', () => {
  const root = mountHtml(
    '<p><span class="katex">' +
      '<span class="katex-mathml"><math>0.948/0.889 × γ^100</math></span>' +
      '<span class="katex-html"><span class="base"><span class="mfrac"><span>0.948</span><span>0.889</span></span><span>×</span><span>γ<sup>100</sup></span></span></span>' +
      '</span> ÷ (推物体后剩下的奖励比例)</p>',
  );
  const katex = root.querySelector('.katex')!;
  const base = root.querySelector('.katex-html > .base')!;
  const mathml = root.querySelector('.katex-mathml')!;
  const sup = root.querySelector('sup')!;

  // Give KaTeX internals distinct bogus rects to prove we never descend into them.
  mathml.getBoundingClientRect = () => new DOMRect(10, 100, 1, 1);
  sup.getBoundingClientRect = () => new DOMRect(90, 95, 22, 12);
  katex.getBoundingClientRect = () => new DOMRect(20, 98, 95, 32);
  base.getBoundingClientRect = () => new DOMRect(20, 98, 95, 32);

  const trailingText = root.querySelector('p')!.lastChild as Text;
  mockTextNodeRects(new Map([[trailingText, [new DOMRect(118, 104, 190, 20)]]]));

  const range = document.createRange();
  range.selectNodeContents(root.querySelector('p')!);
  const rects = collectRangeHighlightRects(range);

  assert.equal(rects.length, 1, 'formula and trailing text on the same line should merge into one underline');
  assert.equal(rects[0].left, 20);
  assert.equal(rects[0].right, 308);
  assert.equal(rects[0].bottom, 130);
});

test('display KaTeX uses tight .base width instead of full-width .katex-html block box', () => {
  const root = mountHtml(
    '<span class="katex-display"><span class="katex">' +
      '<span class="katex-mathml"><math>E = mc^2</math></span>' +
      '<span class="katex-html"><span class="base">E = mc^2</span></span>' +
      '</span></span>',
  );
  const katexHtml = root.querySelector('.katex-html')!;
  const base = root.querySelector('.katex-html > .base')!;
  katexHtml.getBoundingClientRect = () => new DOMRect(0, 50, 720, 30);
  base.getBoundingClientRect = () => new DOMRect(300, 50, 120, 30);

  const range = document.createRange();
  range.selectNodeContents(root);
  const rects = collectRangeHighlightRects(range);

  assert.equal(rects.length, 1);
  assert.equal(rects[0].left, 300);
  assert.equal(rects[0].width, 120);
});

test('table rows underline only non-empty cells and never merge across column gaps', () => {
  const root = mountHtml(
    '<table><tbody><tr><td>旧奖励（推了不扣）</td><td>   </td><td>0.39</td><td>0.65</td></tr></tbody></table>',
  );
  const cells = root.querySelectorAll('td');
  const t0 = cells[0].firstChild as Text;
  const t1 = cells[1].firstChild as Text;
  const t2 = cells[2].firstChild as Text;
  const t3 = cells[3].firstChild as Text;

  mockTextNodeRects(
    new Map([
      [t0, [new DOMRect(20, 200, 140, 20)]],
      [t1, [new DOMRect(180, 200, 40, 20)]],
      [t2, [new DOMRect(380, 200, 32, 20)]],
      [t3, [new DOMRect(520, 200, 32, 20)]],
    ]),
  );

  const range = document.createRange();
  range.selectNodeContents(root.querySelector('tr')!);
  const rects = collectRangeHighlightRects(range);

  assert.equal(rects.length, 3, 'whitespace-only cell must be skipped and separate cells must not merge');
  assert.deepEqual(
    rects.map((r) => ({ left: r.left, width: r.width })),
    [
      { left: 20, width: 140 },
      { left: 380, width: 32 },
      { left: 520, width: 32 },
    ],
  );
});

test('inline bold and plain spans on the same line merge without creating double-layer underlines', () => {
  const merged = mergeHighlightRects([
    { left: 20, top: 300, right: 120, bottom: 320, width: 100, height: 20, cell: null },
    { left: 120, top: 299, right: 260, bottom: 322, width: 140, height: 23, cell: null },
    { left: 262, top: 300, right: 360, bottom: 320, width: 98, height: 20, cell: null },
  ]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].left, 20);
  assert.equal(merged[0].right, 360);
  assert.equal(merged[0].bottom, 322);
});

test('overlapping markers across multiple side chats align on one baseline and drop exact duplicates', () => {
  const normalized = normalizeSourceMarkers([
    { id: 'chat-1', rect: { x: 20, y: 100, width: 300 } },
    { id: 'chat-2', rect: { x: 80, y: 102, width: 90 } },
    { id: 'chat-3', rect: { x: 20, y: 101, width: 300 } },
  ]);

  assert.equal(normalized.length, 2, 'exact duplicate span should be collapsed');
  assert.equal(normalized[0].rect.y, 102);
  assert.equal(normalized[1].rect.y, 102, 'overlapping markers on the same line should share one y baseline');
  assert.equal(normalized[1].id, 'chat-2', 'narrower inner marker should render on top');
});

test('source markers mount inside the centered transcript host and update synchronously on resize', async () => {
  const scrollPane = document.createElement('div');
  const markerHost = document.createElement('div');
  markerHost.dataset.sideChatMarkerHost = 'true';
  const message = document.createElement('div');
  message.dataset.selectionMessage = 'true';
  message.dataset.sourceMessageKey = 'msg-sync';
  message.dataset.sourceRole = 'assistant';
  message.dataset.sourceKind = 'text';
  message.dataset.messageTimestamp = '2026-12-16T09:00:00Z';
  const paragraph = document.createElement('p');
  paragraph.textContent = '保持虚线和文字完全同步移动';
  message.append(paragraph);
  markerHost.append(message);
  scrollPane.append(markerHost);
  document.body.append(scrollPane);

  let hostLeft = 180;
  const textOffsetInHost = 36;
  let textWidth = 220;
  scrollPane.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 800);
  markerHost.getBoundingClientRect = () => new DOMRect(hostLeft, 20, 850, 600);
  const textNode = paragraph.firstChild as Text;
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range) {
      if (this.startContainer === textNode && this.endContainer === textNode) {
        return [new DOMRect(hostLeft + textOffsetInHost, 120, textWidth, 20)] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    },
  });

  const resizeCallbacks: ResizeObserverCallback[] = [];
  const originalResizeObserver = globalThis.ResizeObserver;
  class FakeResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      resizeCallbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: FakeResizeObserver });

  const chats: SideChat[] = [{
    id: 'sync-marker-chat',
    parentSessionId: 'marker-host-session',
    projectId: 'p1',
    model: 'opus',
    effort: 'high',
    createdAt: '2026-12-16T09:00:00Z',
    minimized: true,
    position: { x: 100, y: 100, width: 440, height: 460 },
    draft: '',
    status: 'idle',
    messages: [],
    source: {
      id: 'q-sync',
      text: '保持虚线和文字完全同步移动',
      messageKey: 'msg-sync',
      role: 'assistant',
      kind: 'text',
      startOffset: 0,
      timestamp: '2026-12-16T09:00:00Z',
    },
  }];
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(chats), { status: 200 }));

  try {
    const view = render(
      <SelectionTools
        parentSessionId="marker-host-session"
        active
        containerRef={{ current: scrollPane }}
        messages={[]}
        modelOptions={[]}
        model="opus"
        effort="high"
        provider="claude"
        captureContext={async () => ''}
        onQuote={() => {}}
        onReveal={async () => true}
      />,
    );

    await waitFor(() => {
      assert.equal(markerHost.querySelectorAll('.side-chat-source-mark').length, 1);
    });
    const mark = markerHost.querySelector<HTMLElement>('.side-chat-source-mark')!;
    assert.equal(mark.parentElement?.className, 'side-chat-source-layer');
    assert.equal(mark.parentElement?.parentElement, markerHost, 'markers must live inside the centered host, not the outer scroll pane');
    assert.equal(parseFloat(mark.style.left), 36, 'left coordinate is relative to markerHost, independent of sidebar shift');
    assert.equal(parseFloat(mark.style.width), 220);

    // Sidebar animates: markerHost glides horizontally (hostLeft changes), text stays at the same offset inside markerHost.
    hostLeft = 320;
    // Narrow viewport reflow: text also wraps narrower inside markerHost; ResizeObserver updates synchronously.
    textWidth = 140;
    act(() => {
      for (const callback of resizeCallbacks) callback([], {} as ResizeObserver);
    });
    const updatedMark = markerHost.querySelector<HTMLElement>('.side-chat-source-mark')!;
    assert.equal(parseFloat(updatedMark.style.left), 36);
    assert.equal(parseFloat(updatedMark.style.width), 140, 'ResizeObserver updates marker geometry synchronously before paint');

    view.unmount();
  } finally {
    fetcher.mockRestore();
    if (originalResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: originalResizeObserver });
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    scrollPane.remove();
  }
});
