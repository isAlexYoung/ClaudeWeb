import { useEffect, useRef, useState } from 'react';

const FIT = { scale: 1, x: 0, y: 0 };
type View = typeof FIT;

/** Shared by editor and output previews. Zoom around the pointer, then pan with the primary button. */
export default function ZoomableImage({ src, name, onError }: { src: string; name: string; onError?: () => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  // Scale is relative to the fitted image, so resized panels keep the same zoom level.
  const [view, setView] = useState(FIT);

  function clamp(next: View) {
    const box = viewport.current;
    const img = image.current;
    if (!box || !img || next.scale === 1) return FIT;
    const x = Math.max(0, (img.offsetWidth * next.scale - box.clientWidth) / 2);
    const y = Math.max(0, (img.offsetHeight * next.scale - box.clientHeight) / 2);
    return { scale: next.scale, x: Math.max(-x, Math.min(x, next.x)), y: Math.max(-y, Math.min(y, next.y)) };
  }

  useEffect(() => {
    const box = viewport.current;
    if (!box) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const rect = box.getBoundingClientRect();
      const x = event.clientX - rect.left - rect.width / 2;
      const y = event.clientY - rect.top - rect.height / 2;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      setView(old => {
        const scale = Math.min(16, Math.max(1, old.scale * Math.exp(-delta * 0.002)));
        return clamp({ scale, x: x - (x - old.x) * scale / old.scale, y: y - (y - old.y) * scale / old.scale });
      });
    };
    box.addEventListener('wheel', wheel, { passive: false });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => setView(clamp));
    observer?.observe(box);
    return () => { box.removeEventListener('wheel', wheel); observer?.disconnect(); };
  }, []);

  return <div ref={viewport} className="relative flex min-h-0 w-full flex-1 select-none items-center justify-center overflow-hidden"
    style={{ cursor: view.scale > 1 ? 'grab' : 'zoom-in', touchAction: view.scale > 1 ? 'none' : 'auto' }}
    onDoubleClick={() => setView(view.scale > 1 ? FIT : { ...FIT, scale: 2 })}
    onPointerDown={event => {
      if (event.button !== 0 || view.scale <= 1) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX - view.x, y: event.clientY - view.y };
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start && start.id === event.pointerId) setView(clamp({ scale: view.scale, x: event.clientX - start.x, y: event.clientY - start.y }));
    }}
    onLostPointerCapture={() => { drag.current = null; }}>
    <img ref={image} src={src} alt={name} draggable={false} onError={onError}
      className="pointer-events-none max-h-full max-w-full object-contain"
      style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')' }} />
    {view.scale > 1 && <button type="button" className="absolute bottom-3 rounded-full border bg-background/90 px-3 py-1 text-xs"
      onPointerDown={event => event.stopPropagation()} onClick={() => setView(FIT)}>{Math.round(view.scale * 100)}% ↺</button>}
  </div>;
}
