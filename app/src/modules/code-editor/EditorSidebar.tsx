import { useCallback, useState, useEffect, useRef } from 'react';
import type { CSSProperties, MouseEvent, MutableRefObject } from 'react';

import { useReducedMotion } from '@/shared/hooks/useReducedMotion';
import { useSurfacePresence } from '@/shared/hooks/useSurfacePresence';
import type { CodeEditorFile } from '@/shared/types';
import GeneratedFilePreview from '@/modules/code-editor/GeneratedFilePreview';
import CodeEditor from '@/modules/code-editor/CodeEditor';

type EditorSidebarProps = {
  editingFile: CodeEditorFile | null;
  isMobile: boolean;
  editorExpanded: boolean;
  editorWidth: number;
  isResizing?: boolean;
  hasManualWidth: boolean;
  resizeHandleRef: MutableRefObject<HTMLDivElement | null>;
  onResizeStart: (event: MouseEvent<HTMLDivElement>) => void;
  onCloseEditor: () => void;
  onToggleEditorExpand: () => void;
  // Forwarded to CodeEditor so useEditorSidebar can refuse to swap a dirty
  // buffer for another file without asking.
  onUnsavedChangesChange?: (hasUnsavedChanges: boolean) => void;
  projectPath?: string;
  fillSpace?: boolean;
  onContinueEditing?: (path: string) => void;
  onOpenSource?: (path: string) => void;
};

// Minimum width for the left content (file tree, chat, etc.)
const MIN_LEFT_CONTENT_WIDTH = 200;
// Minimum width for the editor sidebar
const MIN_EDITOR_WIDTH = 280;

/** Used by the project-workspace module to dock the code editor beside the workspace content, with drag-to-resize and pop-out behaviour. */
export default function EditorSidebar({
  editingFile,
  isMobile,
  editorExpanded,
  editorWidth,
  isResizing = false,
  hasManualWidth,
  resizeHandleRef,
  onResizeStart,
  onCloseEditor,
  onToggleEditorExpand,
  onUnsavedChangesChange,
  projectPath,
  fillSpace,
  onContinueEditing,
  onOpenSource,
}: EditorSidebarProps) {
  const isOpen = Boolean(editingFile);
  const reducedMotion = useReducedMotion();
  const { isPresent, presenceProps } = useSurfacePresence(isOpen, 380);
  const [retainedFile, setRetainedFile] = useState<CodeEditorFile | null>(editingFile);
  const [prevOpen, setPrevOpen] = useState(isOpen);
  const [openGeneration, setOpenGeneration] = useState(0);
  // Hold width at 0 for one painted frame on open so the slow-in/slow-out width & fade
  // transition always plays reliably from 0 -> target width across all browsers.
  const [entered, setEntered] = useState(() => reducedMotion && isOpen);
  if (editingFile && editingFile !== retainedFile) {
    setRetainedFile(editingFile);
  }
  if (prevOpen !== isOpen) {
    setPrevOpen(isOpen);
    if (isOpen) {
      setOpenGeneration((generation) => generation + 1);
      setEntered(reducedMotion);
    } else {
      setEntered(false);
    }
  }
  useEffect(() => {
    if (!isOpen || entered || reducedMotion) return;
    let innerFrame = 0;
    const outerFrame = requestAnimationFrame(() => {
      innerFrame = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(outerFrame);
      cancelAnimationFrame(innerFrame);
    };
  }, [isOpen, entered, reducedMotion]);
  const activeFile = editingFile ?? retainedFile;
  const [poppedOut, setPoppedOut] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  // Only the ceiling is state; the applied width is derived below. Holding a
  // second copy of the width meant every drag frame rendered twice, and keeping
  // `editorWidth` in this effect's dependencies rebuilt the ResizeObserver on
  // every one of those frames.
  const [maxEditorWidth, setMaxEditorWidth] = useState<number | null>(null);

  // Track how much room the container can spare so the left content keeps at
  // least MIN_LEFT_CONTENT_WIDTH (and any open right Files dock keeps its width)
  // as the window resizes.
  useEffect(() => {
    if (!isOpen || isMobile || poppedOut) return;

    const updateAvailableWidth = () => {
      if (!containerRef.current) return;
      const parentElement = containerRef.current.parentElement;
      if (!parentElement) return;

      const rightDockWidth = Array.from(parentElement.children)
        .filter((child) => child !== containerRef.current && child.classList.contains('workspace-inspector-dock'))
        .reduce((sum, child) => {
          const target = Number(child.getAttribute('data-target-width'));
          if (Number.isFinite(target) && target >= 0 && child.hasAttribute('data-target-width')) {
            return sum + target;
          }
          return sum + child.getBoundingClientRect().width;
        }, 0);

      const availableWidth = parentElement.clientWidth - rightDockWidth - MIN_LEFT_CONTENT_WIDTH;

      if (availableWidth < MIN_EDITOR_WIDTH) {
        // Not enough space - pop out the editor so user can still see everything
        setPoppedOut(true);
        return;
      }

      setMaxEditorWidth(availableWidth);
    };

    updateAvailableWidth();
    window.addEventListener('resize', updateAvailableWidth);

    // Also use ResizeObserver for more accurate detection
    const resizeObserver = new ResizeObserver(updateAvailableWidth);
    const parentEl = containerRef.current?.parentElement;
    if (parentEl) {
      resizeObserver.observe(parentEl);
      for (const child of Array.from(parentEl.children)) {
        if (child !== containerRef.current && child.classList.contains('workspace-inspector-dock')) {
          resizeObserver.observe(child);
        }
      }
    }

    return () => {
      window.removeEventListener('resize', updateAvailableWidth);
      resizeObserver.disconnect();
    };
  }, [isOpen, isMobile, poppedOut]);

  const effectiveWidth = maxEditorWidth === null
    ? editorWidth
    : Math.min(editorWidth, maxEditorWidth);

  // Closing always leaves the floating layout behind so the next file opens
  // docked again; stable identities keep the editor's keyboard shortcuts and
  // toolbar extension from being rebuilt on every render.
  const handleClose = useCallback(() => {
    setPoppedOut(false);
    onCloseEditor();
  }, [onCloseEditor]);

  const handlePopOut = useCallback(() => setPoppedOut(true), []);

  if (!isPresent || !activeFile) {
    return null;
  }

  // One CodeEditor element in one position for every layout; only the wrappers
  // change, so switching layouts never remounts it and drops the buffer.
  const isFloating = isMobile || poppedOut;

  // In files tab, fill the remaining width unless user has dragged manually.
  const isExpandedVisual = isOpen && (entered || reducedMotion);
  const useFlexLayout = isExpandedVisual && (editorExpanded || (fillSpace && !hasManualWidth));
  const surfaceMinWidth = Math.max(MIN_EDITOR_WIDTH, effectiveWidth - 4);
  const dockPresenceProps = !isFloating
    ? { ...presenceProps, 'data-motion-state': !isOpen ? 'closed' : isExpandedVisual ? 'open' : 'entering' }
    : undefined;
  const floatingPresenceProps = isFloating
    ? { ...presenceProps, 'data-motion-state': !isOpen ? 'closed' : isExpandedVisual ? 'open' : 'entering' }
    : undefined;

  // The resize handle sits in a fixed child slot, so dropping it never shifts
  // the editor's position and remounts it. `contents` makes the wrappers give
  // up their own boxes while the floating editor covers the viewport by itself.
  return (
    <div
      ref={containerRef}
      {...dockPresenceProps}
      data-resizing={isResizing ? 'true' : undefined}
      className={isFloating ? 'contents' : `workspace-editor-dock flex h-full min-w-0 shrink-0 overflow-hidden ${useFlexLayout ? 'flex-1' : ''}`}
      style={isFloating || useFlexLayout ? undefined : { width: isExpandedVisual ? `${effectiveWidth}px` : '0px' } as CSSProperties}
    >
      {!isFloating && !editorExpanded && (
        <div
          ref={resizeHandleRef}
          onMouseDown={onResizeStart}
          className="group relative w-1 flex-shrink-0 cursor-col-resize bg-gray-200 transition-colors hover:bg-blue-500 dark:bg-gray-700 dark:hover:bg-blue-600"
          title="Drag to resize"
        >
          <div className="absolute inset-y-0 left-1/2 w-1 -translate-x-1/2 bg-blue-500 opacity-0 transition-opacity group-hover:opacity-100 dark:bg-blue-600" />
        </div>
      )}

      <div
        {...floatingPresenceProps}
        className={'workspace-editor-surface ' + (isFloating
          ? (activeFile.view === 'preview' ? 'fixed inset-0 z-[9999] overflow-hidden' : 'contents')
          : `h-full min-w-0 flex-1 overflow-hidden border-s border-gray-200 dark:border-gray-700`)}
        style={isFloating || useFlexLayout ? undefined : { minWidth: `${surfaceMinWidth}px` }}
      >
        {activeFile.view === 'preview' ? (
          <GeneratedFilePreview key={activeFile.projectId + ':' + activeFile.path} file={activeFile}
            onClose={handleClose} onContinueEditing={onContinueEditing ? path => { onContinueEditing(path); if (isFloating) handleClose(); } : undefined} onOpenSource={onOpenSource} />
        ) : <CodeEditor
          key={openGeneration}
          file={activeFile}
          onClose={handleClose}
          onUnsavedChangesChange={onUnsavedChangesChange}
          projectPath={projectPath}
          isSidebar={!isFloating}
          isExpanded={!isFloating && editorExpanded}
          onToggleExpand={isFloating ? null : onToggleEditorExpand}
          onPopOut={isFloating ? null : handlePopOut}
        />}
      </div>
    </div>
  );
}
