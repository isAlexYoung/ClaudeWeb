import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { UploadCloud } from 'lucide-react';
import type { DropzoneState } from 'react-dropzone';
import { useTranslation } from 'react-i18next';

function hasOwnDropTarget(event: DragEvent) {
  return Boolean(document.querySelector('[aria-modal="true"], [data-own-file-drop="true"]'))
    || (event.target instanceof Element && Boolean(event.target.closest('[data-local-file-drop]')));
}

function isFileDrag(event: DragEvent) {
  return Array.from(event.dataTransfer?.types ?? []).some((type) => type === 'Files' || type === 'application/x-moz-file')
    || Boolean(event.dataTransfer?.files.length);
}

/** Used by ChatInterface to make the active composer's attachment dropzone fill the viewport. */
export default function ChatAttachmentDropOverlay({ getRootProps, onEarlyDrop }: {
  getRootProps: DropzoneState['getRootProps'];
  onEarlyDrop: (files: File[]) => void;
}) {
  const { t } = useTranslation('chat');
  // Makes the viewport dropzone interactive only while an external file drag is in progress.
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let leaveFrame = 0;
    const reset = () => {
      window.cancelAnimationFrame(leaveFrame);
      setDragging(false);
    };
    const enter = (event: DragEvent) => {
      // Modal upload controls keep ownership of their own drops.
      if (!isFileDrag(event)) return;
      if (hasOwnDropTarget(event)) return reset();
      window.cancelAnimationFrame(leaveFrame);
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (event.relatedTarget) return;
      window.cancelAnimationFrame(leaveFrame);
      // Moving onto the overlay can emit a leave first; let the next enter or over cancel it.
      leaveFrame = window.requestAnimationFrame(reset);
    };
    const drop = (event: DragEvent) => {
      reset();
      if (event.defaultPrevented || !isFileDrag(event) || hasOwnDropTarget(event)) return;
      // The overlay is visual only, so a drag can move into a dedicated file target.
      // The composer's own dropzone prevents the default when it already handled the file.
      event.preventDefault();
      if (event.dataTransfer) onEarlyDrop(Array.from(event.dataTransfer.files));
    };

    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('dragend', reset);
    window.addEventListener('blur', reset);
    return () => {
      window.cancelAnimationFrame(leaveFrame);
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragend', reset);
      window.removeEventListener('blur', reset);
    };
  }, [onEarlyDrop]);

  return createPortal(
    <div {...getRootProps({ onDrop: () => setDragging(false) })} hidden={!dragging} className="pointer-events-none fixed inset-0 z-[1000] bg-background/45 backdrop-blur-sm">
      {dragging && (
        <div className="pointer-events-none flex h-full items-center justify-center p-4">
          <div role="status" className="flex max-w-full flex-col items-center gap-3 rounded-2xl border border-dashed border-primary/50 bg-card px-8 py-7 text-center shadow-lg">
            <UploadCloud aria-hidden="true" className="h-8 w-8 text-primary" />
            <span className="text-base font-medium text-foreground">{t('input.dropFiles')}</span>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
