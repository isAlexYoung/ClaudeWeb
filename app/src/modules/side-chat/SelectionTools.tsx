import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { ProjectMemoryEditor } from '@/modules/project-memory';
import type { ChatMessage, ProviderModelOption, SideChat, TextQuote } from '@/shared/types';
import { catalogModelName } from '@/shared/utils';
import { setSideChatDefaultOrigin, setSideChatMotionOrigin, useSideChats } from '@/modules/side-chat/hooks/useSideChats';
import { SideChatWindow } from '@/modules/side-chat/SideChatWindow';
import { captureTextQuote, collectRangeHighlightRects, locateQuoteRange, normalizeSourceMarkers } from '@/modules/side-chat/utils/selectionAnchor';
import '@/modules/side-chat/side-chat.css';

type Props = {
  parentSessionId: string | null; active: boolean; containerRef: RefObject<HTMLDivElement>;
  messages: ChatMessage[]; modelOptions: ProviderModelOption[]; model: string; effort: string; provider: string;
  captureContext: () => Promise<string>;
  onQuote: (quote: TextQuote) => void; onReveal: (source: TextQuote) => Promise<boolean>;
  memoryProject?: { id: string; name: string } | null;
};
type SourceMarker = { id: string; rect: { x: number; y: number; width: number } };
type MarkerState = { host: HTMLElement | null; items: SourceMarker[] };
const EMPTY_MARKERS: MarkerState = { host: null, items: [] };

function resolveMarkerHost(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('[data-side-chat-marker-host="true"]') ?? root;
}

function markersEqual(a: MarkerState, b: MarkerState): boolean {
  if (a.host !== b.host || a.items.length !== b.items.length) return false;
  for (let i = 0; i < a.items.length; i++) {
    const left = a.items[i];
    const right = b.items[i];
    if (
      left.id !== right.id ||
      Math.abs(left.rect.x - right.rect.x) > 0.25 ||
      Math.abs(left.rect.y - right.rect.y) > 0.25 ||
      Math.abs(left.rect.width - right.rect.width) > 0.25
    ) {
      return false;
    }
  }
  return true;
}

/** Used by ChatInterface for selection actions, original-text markers and independent floating windows. */
export function SelectionTools(props: Props) {
  const { t } = useTranslation('common');
  const collection = useSideChats(props.parentSessionId);
  // Freeze selected text and its initial toolbar position before the live transcript can change.
  const [selection, setSelection] = useState<ReturnType<typeof captureTextQuote>>(null);
  // Marker rectangles are measured relative to the centered transcript column so sidebar
  // width animations move text and dashed underlines in lockstep with zero frame lag.
  const [markerState, setMarkerState] = useState<MarkerState>(EMPTY_MARKERS);
  const markerStateRef = useRef<MarkerState>(EMPTY_MARKERS);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  // Instant macOS-style launch shell shown while a new side chat is being created on the server.
  const [launching, setLaunching] = useState<{
    source: TextQuote;
    position: SideChat['position'];
    origin: { x: number; y: number };
  } | null>(null);
  // Freeze the destination and source while a memory is edited; streaming text cannot alter either.
  const [memory, setMemory] = useState<{ source: TextQuote; anchor: { x: number; y: number } } | null>(null);
  // A successful write is acknowledged independently of side-chat API errors.
  const [memorySaved, setMemorySaved] = useState(false);
  const creatingRef = useRef(false);
  const latest = useRef({ props, collection }); latest.current = { props, collection };
  const toolbarRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setSelection(null); setError(''); setLaunching(null); }, [props.parentSessionId, props.active]);
  useEffect(() => { setMemory(null); setMemorySaved(false); }, [props.parentSessionId, props.active, props.memoryProject?.id]);
  useEffect(() => { if (!memorySaved) return; const timer = setTimeout(() => setMemorySaved(false), 5000); return () => clearTimeout(timer); }, [memorySaved]);
  useEffect(() => {
    if (!props.active) return;
    // Wait until a drag finishes (pointerup) or a touch/keyboard selection settles
    // before showing the toolbar so it never pops up and jumps around mid-selection.
    const SETTLE_DELAY_MS = 260;
    let frame = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let isPointerSelecting = false;

    const clearScheduled = () => {
      cancelAnimationFrame(frame);
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
    };

    const captureNow = () => {
      clearScheduled();
      frame = requestAnimationFrame(() => {
        const root = props.containerRef.current;
        const selected = window.getSelection();
        setSelection(root && selected ? captureTextQuote(root, selected) : null);
      });
    };

    const handleSelectionChange = () => {
      const selected = window.getSelection();
      if (!selected || selected.isCollapsed || selected.rangeCount === 0) {
        clearScheduled();
        setSelection(null);
        return;
      }
      if (isPointerSelecting) return;
      clearScheduled();
      settleTimer = setTimeout(captureNow, SETTLE_DELAY_MS);
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (toolbarRef.current?.contains(event.target as Node)) return;
      if (event.button === 0 || event.button === undefined) isPointerSelecting = true;
      clearScheduled();
      setSelection(null);
    };

    const handlePointerEnd = (event: PointerEvent) => {
      if (!isPointerSelecting) return;
      isPointerSelecting = false;
      if (toolbarRef.current?.contains(event.target as Node)) return;
      captureNow();
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearScheduled();
        setSelection(null);
        return;
      }
      if (isPointerSelecting || event.shiftKey || settleTimer === null) return;
      captureNow();
    };

    const handleWindowBlur = () => {
      isPointerSelecting = false;
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
    document.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      clearScheduled();
      document.removeEventListener('selectionchange', handleSelectionChange);
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
      document.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [props.active, props.containerRef]);
  useEffect(() => {
    const root = props.containerRef.current;
    if (!root || !props.active) {
      markerStateRef.current = EMPTY_MARKERS;
      setMarkerState(EMPTY_MARKERS);
      return;
    }
    let frame = 0;
    let observing = false;
    const computeState = (): MarkerState => {
      const viewport = root.getBoundingClientRect();
      const host = resolveMarkerHost(root);
      const hostRect = host.getBoundingClientRect();
      const originX = hostRect.left + host.clientLeft - host.scrollLeft;
      const originY = hostRect.top + host.clientTop - host.scrollTop;
      const next: SourceMarker[] = [];
      for (const chat of latest.current.collection.chats) {
        const range = locateQuoteRange(root, chat.source);
        if (!range) {
          setSideChatDefaultOrigin(chat.id, null);
          continue;
        }
        let firstOrigin: { x: number; y: number } | null = null;
        for (const rect of collectRangeHighlightRects(range)) {
          const left = Math.max(rect.left, viewport.left);
          const right = Math.min(rect.right, viewport.right);
          const width = Math.max(0, right - left);
          if (width >= 2) {
            if (!firstOrigin) firstOrigin = { x: left + width / 2, y: rect.bottom };
            next.push({ id: chat.id, rect: { x: left - originX, y: rect.bottom - originY, width } });
          }
        }
        setSideChatDefaultOrigin(chat.id, firstOrigin);
        const row = range.startContainer.parentElement?.closest('[data-selection-message]');
        if (row) resize?.observe(row);
      }
      if (host !== root) resize?.observe(host);
      return { host, items: normalizeSourceMarkers(next) };
    };
    const commit = (sync: boolean) => {
      const next = computeState();
      if (markersEqual(markerStateRef.current, next)) return;
      markerStateRef.current = next;
      if (sync && observing) flushSync(() => setMarkerState(next));
      else setMarkerState(next);
    };
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => commit(false));
    };
    const mutation = new MutationObserver((records) => {
      if (records.every((record) => {
        const node = record.target;
        const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
        return Boolean(element?.closest('.side-chat-source-layer'));
      })) {
        return;
      }
      measure();
    });
    mutation.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-state', 'style'] });
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      commit(true);
    });
    resize?.observe(root);
    const initialHost = resolveMarkerHost(root);
    if (initialHost !== root) resize?.observe(initialHost);
    observing = true;
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observing = false;
      cancelAnimationFrame(frame);
      mutation.disconnect();
      resize?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [props.active, props.containerRef, collection.chats]);
  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    const jump = async (event: Event) => {
      const detail = (event as CustomEvent<{ parentSessionId: string; id?: string; source?: TextQuote }>).detail;
      const current = latest.current;
      if (detail.parentSessionId !== current.props.parentSessionId) return;
      const source = event.type === 'claudeweb:quote-jump' ? detail.source : current.collection.chats.find(c => c.id === detail.id)?.source;
      if (!source) return;
      if (!await current.props.onReveal(source)) { if (!cancelled) setError(t('sideChat.quoteOriginMissing')); return; }
      // Lazy rows and a collapsed thinking disclosure may need a few commits before their text is mounted.
      const attempt = (remaining: number) => requestAnimationFrame(() => {
        if (cancelled) return;
        const root = current.props.containerRef.current; if (!root) return;
        let range = locateQuoteRange(root, source);
        if (!range && source.kind === 'thinking') {
          const row = Array.from(root.querySelectorAll<HTMLElement>('[data-source-message-key], [data-source-message-keys]')).find(el => el.dataset.sourceMessageKey === source.messageKey || JSON.parse(el.dataset.sourceMessageKeys || '[]').includes(source.messageKey));
          row?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click();
          range = locateQuoteRange(root, source);
        }
        if (!range) { if (remaining) attempt(remaining - 1); else setError(t('sideChat.quoteOriginMissing')); return; }
        const rect = range.getBoundingClientRect(); const bounds = root.getBoundingClientRect();
        root.scrollTop += rect.top - bounds.top - Math.min(100, root.clientHeight / 4);
        setError('');
      });
      attempt(24);
    };
    window.addEventListener('claudeweb:sidechat-jump', jump);
    window.addEventListener('claudeweb:quote-jump', jump);
    return () => { cancelled = true; window.removeEventListener('claudeweb:sidechat-jump', jump); window.removeEventListener('claudeweb:quote-jump', jump); };
  }, [props.active, props.parentSessionId, t]);
  useEffect(() => {
    if (!props.active || !props.parentSessionId) return;
    const key = `claudeweb:memory-jump:${props.parentSessionId}`;
    const timer = setTimeout(() => {
      try {
        const raw = sessionStorage.getItem(key); if (!raw) return;
        const pending = JSON.parse(raw); sessionStorage.removeItem(key);
        if (pending.expiresAt > Date.now() && typeof pending.source?.text === 'string') window.dispatchEvent(new CustomEvent('claudeweb:quote-jump', { detail: pending }));
      } catch { sessionStorage.removeItem(key); }
    }, props.messages.length ? 0 : 2000);
    return () => clearTimeout(timer);
  }, [props.active, props.parentSessionId, props.messages.length]);
  const create = async () => {
    if (!selection || creatingRef.current || !props.parentSessionId) return;
    creatingRef.current = true; setCreating(true); setError('');
    const captured = selection;
    const targetPosition: SideChat['position'] = {
      x: Math.max(8, Math.min(captured.rect.right + 12, window.innerWidth - 448)),
      y: Math.max(8, Math.min(captured.rect.bottom + 12, window.innerHeight - 468)),
      width: 440,
      height: 460,
    };
    const anchor = {
      x: captured.rect.left + captured.rect.width / 2,
      y: captured.rect.top + captured.rect.height / 2,
    };
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    setLaunching({
      source: captured.source,
      position: targetPosition,
      origin: {
        x: Math.round(anchor.x - (targetPosition.x + targetPosition.width / 2)),
        y: Math.round(anchor.y - (targetPosition.y + targetPosition.height / 2)),
      },
    });
    // Serialize now: subsequent main-chat tokens must not mutate the side chat's starting context.
    const capturedContext = props.captureContext();
    try {
      const context = await capturedContext;
      const chat = await collection.create(captured.source, context, props.model, props.effort, targetPosition);
      if (chat) {
        setSideChatMotionOrigin(chat.id, anchor);
        void collection.update(chat.id, { position: targetPosition }).catch(() => setError(t('sideChat.saveFailed')));
      }
    } catch (e) { setError(e instanceof Error && e.message === 'SIDE_CHAT_PROVIDER_UNSUPPORTED' ? t('sideChat.unsupported') : t('sideChat.createFailed')); }
    finally {
      creatingRef.current = false;
      setCreating(false);
      setLaunching(null);
    }
  };
  const activeModelOption = props.modelOptions.find(option => option.value === props.model);
  const launchingModelLabel = activeModelOption ? catalogModelName(activeModelOption) || 'Claude' : props.model === 'default' ? 'Claude' : props.model;
  return <>
    {props.active && selection && createPortal(<div data-side-chat-surface="true" ref={toolbarRef} className="text-selection-actions" role="toolbar" aria-label={t('sideChat.selectionActions')}
      style={{ left: Math.max(8, Math.min(selection.rect.left, window.innerWidth - 330)), top: Math.max(8, Math.min(selection.rect.bottom + 7, window.innerHeight - 48)), maxWidth: 'calc(100vw - 16px)' }}
      onPointerDown={event => event.preventDefault()}>
      <button type="button" onClick={() => { props.onQuote(selection.source); setSelection(null); window.getSelection()?.removeAllRanges(); }}>{t('sideChat.quote')}</button>
      <button type="button" disabled={creating || !props.parentSessionId} onClick={() => void create()}>{t('sideChat.title')}</button>
      <button type="button" disabled={!props.memoryProject || !props.parentSessionId} title={!props.memoryProject ? t('projectMemory.chooseProject') : undefined} onClick={() => {
        setMemory({ source: selection.source, anchor: { x: selection.rect.left, y: selection.rect.bottom + 46 } }); setSelection(null); window.getSelection()?.removeAllRanges();
      }}>{t('projectMemory.write')}</button>
    </div>, document.body)}
    {props.active && memory && props.memoryProject && props.parentSessionId && <ProjectMemoryEditor key={props.memoryProject.id} projectId={props.memoryProject.id} projectName={props.memoryProject.name} sessionId={props.parentSessionId}
      source={memory.source} anchor={memory.anchor} onClose={() => setMemory(null)} onSaved={() => setMemorySaved(true)} />}
    {memorySaved && <div role="status" className="project-memory-toast">{t('projectMemory.saved')}</div>}
    {props.active && markerState.host?.isConnected && markerState.items.length > 0 && createPortal(
      <div className="side-chat-source-layer">
        {markerState.items.map((marker, index) => (
          <button
            key={`${marker.id}:${index}`}
            className="side-chat-source-mark"
            title={t('sideChat.expand')}
            aria-label={t('sideChat.expand')}
            style={{ left: marker.rect.x, top: marker.rect.y - 1, width: marker.rect.width }}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setSideChatMotionOrigin(marker.id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
              void collection.update(marker.id, { minimized: false }).catch(() => setError(t('sideChat.saveFailed')));
            }}
          />
        ))}
      </div>,
      markerState.host,
    )}
    {props.active && launching && createPortal(
      <section
        data-side-chat-surface="true"
        data-motion="opening"
        role="status"
        aria-label={t('sideChat.title')}
        className="side-chat-window"
        style={{
          left: launching.position.x,
          top: launching.position.y,
          width: launching.position.width,
          height: launching.position.height,
          zIndex: 160,
          '--side-chat-origin-x': `${launching.origin.x}px`,
          '--side-chat-origin-y': `${launching.origin.y}px`,
        } as CSSProperties}
      >
        <header>
          <strong>{t('sideChat.title')} {collection.chats.length + 1}</strong>
          <small>{launchingModelLabel}</small>
        </header>
        <details className="side-chat-origin"><summary title={launching.source.text}>{launching.source.text}</summary></details>
        <div className="side-chat-messages">
          <div className="side-chat-launch-skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      </section>,
      document.body,
    )}
    {collection.chats.map((chat, index) => <SideChatWindow key={chat.id} chat={chat} number={index + 1} active={props.active}
      modelLabel={(() => { const option = props.modelOptions.find(option => option.value === chat.model); return option ? catalogModelName(option) || 'Claude' : chat.model === 'default' ? 'Claude' : chat.model; })()}
      onUpdate={patch => collection.update(chat.id, patch)} onSend={content => collection.send(chat.id, content)} onStop={() => collection.stop(chat.id)} onDelete={() => collection.remove(chat.id)} />)}
    {props.active && (error || collection.error) && <div role="alert" className="side-chat-notice">{error || t('sideChat.loadFailed')}<button type="button" onClick={() => { setError(''); void collection.refresh(); }}>{t('sideChat.retry')}</button></div>}
  </>;
}
