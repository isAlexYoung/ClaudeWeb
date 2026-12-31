import { useEffect, useRef, useState } from 'react';
import { Images, ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useMarkdownImageSrc } from '@/modules/chat/hooks/useMarkdownImageSrc';
import { parseToolPayload } from '@/modules/chat/utils/messageTransforms';
import type { ChatMessage } from '@/shared/types';

type Props = {
  projectId: string;
  messages: readonly ChatMessage[];
  onOpen?: (path: string) => void;
};

function Thumbnail({ projectId, path, onOpen }: Omit<Props, 'messages'> & { path: string }) {
  const button = useRef<HTMLButtonElement>(null);
  // Fetch only the thumbnails near the viewport, including on long replays.
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (!button.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => setNear(entries.some(entry => entry.isIntersecting)),
      { rootMargin: '400px' });
    observer.observe(button.current);
    return () => observer.disconnect();
  }, []);
  const { src, failed } = useMarkdownImageSrc(path, near ? projectId : null, true);
  const name = path.split(/[\\/]/).pop() || path;
  return <button ref={button} type="button" title={path} aria-label={name}
    className="flex h-24 min-w-20 max-w-48 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted/30 hover:border-primary"
    onClick={() => onOpen?.(path)}>
    {failed || invalid ? <span className="flex items-center gap-1 truncate px-2"><ImageOff size={15} />{name}</span>
      : src && <img src={src} alt="" decoding="async" onError={() => setInvalid(true)} className="h-full w-auto object-contain" />}
  </button>;
}

/** A compact strip outside the collapsed process, without opening other tool details. */
export default function ViewedImages({ messages, projectId, onOpen }: Props) {
  const { t } = useTranslation('chat');
  const paths = new Set<string>();
  function add(entry: Pick<ChatMessage, 'toolName' | 'toolInput' | 'toolResult'>) {
    if (entry.toolName !== 'Read' || !entry.toolResult || entry.toolResult.isError) return;
    const input = parseToolPayload(entry.toolInput) as { file_path?: unknown } | null;
    const path = input?.file_path;
    if (typeof path === 'string' && /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(path)
      && !/^(?:[a-z]+:|[\\/]{2})/i.test(path)) paths.add(path);
  }
  for (const message of messages) {
    if (message.isToolUse) add(message);
    for (const entry of message.subagentActivity ?? []) if (entry.kind === 'tool') add(entry);
  }
  if (!paths.size) return null;
  return <div className="min-w-0 px-3 text-xs text-muted-foreground sm:px-0">
    <div className="mb-2 flex items-center gap-2"><Images size={15} />{t('responseProcess.images', { count: paths.size })}</div>
    <div className="flex gap-2 overflow-x-auto pb-1">
      {[...paths].map(path => <Thumbnail key={projectId + ':' + path} projectId={projectId} path={path} onOpen={onOpen} />)}
    </div>
  </div>;
}
