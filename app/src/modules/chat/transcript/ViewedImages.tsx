import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Images, ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useViewedImage } from '@/modules/chat/hooks/useViewedImage';

type Props = {
  projectId: string;
  readKey: string;
  paths: string[];
  onOpen?: (path: string, diff?: null, line?: null, view?: 'editor', snapshot?: Blob) => void;
};

function Thumbnail({ projectId, readKey, path, onOpen }: Omit<Props, 'paths'> & { path: string }) {
  const button = useRef<HTMLButtonElement>(null);
  // Observe only until first visibility. Scrolling horizontally must not discard a loaded image.
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!button.current || visible) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: '400px' });
    observer.observe(button.current);
    return () => observer.disconnect();
  }, [visible]);

  const { image, failed, retry, decodeFailed } = useViewedImage(projectId, readKey, path, visible);
  const name = path.split(/[\\/]/).pop() || path;
  return <button ref={button} type="button" title={path} aria-label={name}
    className="flex h-24 min-w-20 max-w-48 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted/30 hover:border-primary"
    onClick={() => {
      if (failed) retry();
      if (image) onOpen?.(path, null, null, 'editor', image.blob);
      else onOpen?.(path);
    }}>
    {failed ? <span className="flex items-center gap-1 truncate px-2"><ImageOff size={15} />{name}</span>
      : image ? <img src={image.url} alt="" decoding="async" onError={decodeFailed} className="h-full w-auto object-contain" />
        : <span className="h-full w-28 animate-pulse bg-muted" />}
  </button>;
}

/** Chat renders each consecutive run of viewed images alongside the other process rows. */
export default function ViewedImages({ paths, projectId, readKey, onOpen }: Props) {
  const { t } = useTranslation('chat');
  // Images start visible; folding them does not affect adjacent tool details.
  const [expanded, setExpanded] = useState(true);
  return <div className="chat-message tool min-w-0 px-3 sm:px-0">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
      className="workspace-tool-toggle flex items-center gap-2 rounded-md py-0.5 text-[13px] font-normal transition-colors">
      <ChevronRight size={14} aria-hidden className={expanded ? 'rotate-90' : ''} />
      <Images size={15} aria-hidden />{t('responseProcess.images', { count: paths.length })}
    </button>
    {expanded && <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
      {paths.map(path => <Thumbnail key={JSON.stringify([projectId, readKey, path])}
        projectId={projectId} readKey={readKey} path={path} onOpen={onOpen} />)}
    </div>}
  </div>;
}
