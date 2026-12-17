import type { TextQuote } from '@/shared/types';

export type HighlightRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export type SourceMarker = {
  id: string;
  rect: { x: number; y: number; width: number };
};

type TaggedRect = HighlightRect & {
  cell: Element | null;
};

const SKIP_SELECTOR = '.katex-mathml, .sr-only, button, script, style';
const HORIZONTAL_MERGE_GAP_PX = 12;
const VERTICAL_OVERLAP_RATIO = 0.5;
const MIN_SVG_CHART_SIZE_PX = 24;
const SAME_LINE_Y_SNAP_PX = 4;

function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function toHighlightRect(rect: DOMRectReadOnly): HighlightRect | null {
  if (!(rect.width > 0 && rect.height > 0)) return null;
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function katexVisualRects(katexEl: Element): HighlightRect[] {
  const html = katexEl.querySelector<HTMLElement>('.katex-html');
  if (html) {
    // Direct `.base` children are inline-block glyph groups, so even inside a
    // full-width centered `.katex-display` block they yield the tight formula
    // width without descending into fraction numerators or raised superscripts.
    const bases = Array.from(html.children).filter((child) => child.classList.contains('base'));
    if (bases.length > 0) {
      const rects = bases
        .map((base) => toHighlightRect(base.getBoundingClientRect()))
        .filter((rect): rect is HighlightRect => rect !== null);
      if (rects.length > 0) return rects;
    }
    const htmlRect = toHighlightRect(html.getBoundingClientRect());
    if (htmlRect) return [htmlRect];
  }
  const fallback = toHighlightRect(katexEl.getBoundingClientRect());
  return fallback ? [fallback] : [];
}

/**
 * Returns the clamped portion of `node` that lies strictly inside `range`, or
 * null when `node` lies outside or only touches `range` at a zero-width edge.
 */
function intersectNodeWithRange(range: Range, node: Node): Range | null {
  const doc = node.ownerDocument;
  if (!doc) return null;
  const nodeRange = doc.createRange();
  nodeRange.selectNode(node);
  // range.end <= node.start  OR  range.start >= node.end  => no overlap.
  if (range.compareBoundaryPoints(Range.START_TO_END, nodeRange) <= 0) return null;
  if (range.compareBoundaryPoints(Range.END_TO_START, nodeRange) >= 0) return null;
  if (range.compareBoundaryPoints(Range.START_TO_START, nodeRange) > 0) {
    nodeRange.setStart(range.startContainer, range.startOffset);
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, nodeRange) < 0) {
    nodeRange.setEnd(range.endContainer, range.endOffset);
  }
  return nodeRange;
}

function rectsOnSameVisualLine(a: HighlightRect, b: HighlightRect): boolean {
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const minHeight = Math.min(a.height, b.height);
  if (minHeight > 0 && overlap >= minHeight * VERTICAL_OVERLAP_RATIO) return true;
  return Math.abs(a.bottom - b.bottom) <= SAME_LINE_Y_SNAP_PX;
}

/**
 * Merges adjacent/overlapping inline leaf rects (text runs, bold spans, inline
 * code, atomic KaTeX widgets) that sit on the same visual line inside the same
 * table cell so each visual line gets a single clean underline with no double
 * layer and no gap-bridging across table columns.
 */
export function mergeHighlightRects(raw: TaggedRect[]): HighlightRect[] {
  const valid = raw.filter((rect) => rect.width >= 1 && rect.height >= 1);
  if (valid.length <= 1) return valid.map(({ left, top, right, bottom, width, height }) => ({ left, top, right, bottom, width, height }));

  const sorted = [...valid].sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Array<{ cell: Element | null; top: number; bottom: number; height: number; items: TaggedRect[] }> = [];

  for (const rect of sorted) {
    const line = lines.find(
      (candidate) =>
        candidate.cell === rect.cell &&
        rectsOnSameVisualLine(
          { left: 0, right: 0, width: 0, top: candidate.top, bottom: candidate.bottom, height: candidate.height },
          rect,
        ),
    );
    if (line) {
      line.items.push(rect);
      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, rect.bottom);
      line.height = line.bottom - line.top;
    } else {
      lines.push({ cell: rect.cell, top: rect.top, bottom: rect.bottom, height: rect.height, items: [rect] });
    }
  }

  const merged: HighlightRect[] = [];
  for (const line of lines) {
    const ordered = line.items.sort((a, b) => a.left - b.left);
    let current: HighlightRect = {
      left: ordered[0].left,
      top: ordered[0].top,
      right: ordered[0].right,
      bottom: ordered[0].bottom,
      width: ordered[0].width,
      height: ordered[0].height,
    };
    for (let index = 1; index < ordered.length; index += 1) {
      const next = ordered[index];
      if (next.left <= current.right + HORIZONTAL_MERGE_GAP_PX) {
        current.left = Math.min(current.left, next.left);
        current.right = Math.max(current.right, next.right);
        current.top = Math.min(current.top, next.top);
        current.bottom = Math.max(current.bottom, next.bottom);
        current.width = current.right - current.left;
        current.height = current.bottom - current.top;
      } else {
        if (current.width >= 2) merged.push(current);
        current = {
          left: next.left,
          top: next.top,
          right: next.right,
          bottom: next.bottom,
          width: next.width,
          height: next.height,
        };
      }
    }
    if (current.width >= 2) merged.push(current);
  }
  return merged;
}

/**
 * Collects clean per-line highlight boxes for `range` by measuring only visible
 * text leaf slices and atomic inline/media elements (`.katex`, `<img>`, chart
 * `<svg>`), avoiding full-width block container boxes, KaTeX internal
 * numerator/superscript fragments, and whitespace-only nodes.
 */
export function collectRangeHighlightRects(range: Range): HighlightRect[] {
  if (range.collapsed) return [];
  const doc = range.startContainer.ownerDocument;
  if (!doc) return [];

  const ancestorEl = elementOf(range.commonAncestorContainer);
  if (ancestorEl?.closest(SKIP_SELECTOR)) return [];

  // Selection contained wholly inside one KaTeX formula: underline the whole formula once.
  const enclosingKatex = ancestorEl?.closest<HTMLElement>('.katex');
  if (enclosingKatex) {
    const cell = enclosingKatex.closest('td, th');
    return mergeHighlightRects(katexVisualRects(enclosingKatex).map((rect) => ({ ...rect, cell })));
  }

  const collected: TaggedRect[] = [];

  const pushAtomic = (el: Element) => {
    const rect = toHighlightRect(el.getBoundingClientRect());
    if (rect) collected.push({ ...rect, cell: el.closest('td, th') });
  };

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      if (!text) return;
      let start = 0;
      let end = text.length;
      if (node === range.startContainer) start = range.startOffset;
      if (node === range.endContainer) end = range.endOffset;
      if (node !== range.startContainer && node !== range.endContainer) {
        if (!intersectNodeWithRange(range, node)) return;
      }
      if (start >= end) return;
      const slice = text.slice(start, end);
      const firstNonSpace = slice.search(/\S/);
      if (firstNonSpace < 0) return;
      const lastNonSpaceEnd = slice.trimEnd().length;
      const sub = doc.createRange();
      sub.setStart(node, start + firstNonSpace);
      sub.setEnd(node, start + lastNonSpaceEnd);
      if (typeof sub.getClientRects !== 'function') return;
      const cell = node.parentElement?.closest('td, th') ?? null;
      for (const rawRect of Array.from(sub.getClientRects())) {
        const rect = toHighlightRect(rawRect);
        if (rect) collected.push({ ...rect, cell });
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (el.matches(SKIP_SELECTOR)) return;

    const overlap = node === range.commonAncestorContainer ? range : intersectNodeWithRange(range, el);
    if (!overlap) return;

    if (el.matches('.katex')) {
      if (!/\S/.test(overlap.toString())) return;
      const cell = el.closest('td, th');
      for (const rect of katexVisualRects(el)) {
        collected.push({ ...rect, cell });
      }
      return;
    }

    if (el.tagName === 'IMG') {
      pushAtomic(el);
      return;
    }

    if (el.tagName.toLowerCase() === 'svg') {
      const rect = toHighlightRect(el.getBoundingClientRect());
      if (rect && rect.width >= MIN_SVG_CHART_SIZE_PX && rect.height >= MIN_SVG_CHART_SIZE_PX) {
        collected.push({ ...rect, cell: el.closest('td, th') });
      }
      return;
    }

    for (const child of Array.from(el.childNodes)) {
      visit(child);
    }
  };

  visit(range.commonAncestorContainer);
  return mergeHighlightRects(collected);
}

/**
 * Aligns overlapping markers from distinct side chats onto a single baseline
 * (preventing misaligned double dashed lines) and removes exact duplicate spans,
 * ordering narrower markers on top so clicking an inner quote opens it first.
 */
export function normalizeSourceMarkers(markers: SourceMarker[]): SourceMarker[] {
  const ordered = [...markers].sort((a, b) => b.rect.width - a.rect.width);
  const result: SourceMarker[] = [];

  for (const marker of ordered) {
    if (marker.rect.width < 2) continue;
    let adjustedY = marker.rect.y;
    let duplicateIndex = -1;

    for (let index = 0; index < result.length; index += 1) {
      const existing = result[index];
      const horizontalOverlap =
        Math.min(existing.rect.x + existing.rect.width, marker.rect.x + marker.rect.width) >
        Math.max(existing.rect.x, marker.rect.x);
      if (!horizontalOverlap || Math.abs(existing.rect.y - adjustedY) > SAME_LINE_Y_SNAP_PX) continue;

      adjustedY = Math.max(existing.rect.y, adjustedY);
      existing.rect.y = adjustedY;

      if (
        Math.abs(existing.rect.x - marker.rect.x) <= 2 &&
        Math.abs(existing.rect.width - marker.rect.width) <= 2
      ) {
        duplicateIndex = index;
      }
    }

    const placed: SourceMarker = { id: marker.id, rect: { x: marker.rect.x, y: adjustedY, width: marker.rect.width } };
    if (duplicateIndex >= 0) {
      result[duplicateIndex] = placed;
    } else {
      result.push(placed);
    }
  }
  return result;
}

/** Used by SelectionTools to capture only one visible transcript message at a time. */
export function captureTextQuote(root: HTMLElement, selection: Selection): { source: TextQuote; rect: DOMRect } | null {
  if (selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const start = (range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement) as Element | null;
  const end = (range.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer : range.endContainer.parentElement) as Element | null;
  const row = start?.closest<HTMLElement>('[data-selection-message]');
  if (!row || !root.contains(row) || end?.closest('[data-selection-message]') !== row || start?.closest('button, textarea, input')) return null;
  const text = range.toString();
  if (!text.trim() || text.length > 100_000) return null;
  const prefix = range.cloneRange(); prefix.selectNodeContents(row); prefix.setEnd(range.startContainer, range.startOffset);
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1] || range.getBoundingClientRect();
  return { source: {
    id: crypto.randomUUID(), messageKey: row.dataset.sourceMessageKey || '', text,
    role: row.dataset.sourceRole || 'assistant',
    kind: row.dataset.sourceKind === 'thinking' || start?.closest('[data-quote-kind="thinking"]') ? 'thinking' : 'text',
    startOffset: prefix.toString().length, timestamp: row.dataset.messageTimestamp || '',
  }, rect };
}

/** Used by SelectionTools to re-anchor a saved excerpt without mutating React-managed markdown nodes. */
export function locateQuoteRange(root: HTMLElement, source: TextQuote): Range | null {
  const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-selection-message]'));
  // Inline reasoning and the visible answer share a source identity after the process is folded separately.
  let row = rows.find(el => el.dataset.sourceMessageKey === source.messageKey && el.dataset.sourceKind === source.kind)
    || rows.find(el => el.dataset.sourceMessageKey === source.messageKey);
  if (!row) {
    const candidates = rows.filter(el => el.dataset.sourceRole === source.role && el.textContent?.includes(source.text));
    row = candidates.find(el => source.timestamp && new Date(el.dataset.messageTimestamp || '').getTime() === new Date(source.timestamp).getTime());
    if (!row && candidates.length === 1) row = candidates[0];
  }
  if (!row) return null;
  const text = row.textContent || '';
  let start = source.startOffset;
  if (text.slice(start, start + source.text.length) !== source.text) {
    start = text.indexOf(source.text);
    // A changed paragraph with duplicate text is ambiguous; never underline the wrong occurrence.
    if (start < 0 || text.indexOf(source.text, start + 1) >= 0) return null;
  }
  const end = start + source.text.length;
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const range = document.createRange(); let offset = 0; let started = false;
  while (walker.nextNode()) {
    const node = walker.currentNode; const length = node.textContent?.length || 0;
    if (!started && start < offset + length) { range.setStart(node, start - offset); started = true; }
    if (started && end <= offset + length) { range.setEnd(node, end - offset); return range; }
    offset += length;
  }
  return null;
}
