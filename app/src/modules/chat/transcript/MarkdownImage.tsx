import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImageOff, Maximize2 } from 'lucide-react';

import { usePaletteOps } from '@/modules/command-palette';
import { isBrowserLoadableSrc, toWorkspacePath, useMarkdownImageSrc } from '@/modules/chat/hooks/useMarkdownImageSrc';
import { useMarkdownWorkspaceProjectId } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { ImageLightbox } from '@/modules/chat/transcript/ChatMessageImages';

type MarkdownImageProps = {
  node?: unknown;
  src?: string;
  alt?: string;
  title?: string;
};

/**
 * `img` renderer for chat markdown. Shows images the model references by
 * workspace path (screenshots it took, files it generated) inline, with the
 * same click-to-expand lightbox as user attachments. Used by the shared
 * Markdown component overrides.
 */
export function MarkdownImage({ node: _node, src, alt, title }: MarkdownImageProps) {
  const { t } = useTranslation();
  const projectId = useMarkdownWorkspaceProjectId();
  const { openFileInEditor } = usePaletteOps();
  const source = src ?? '';
  const { src: resolved, failed } = useMarkdownImageSrc(source, projectId);
  const [expanded, setExpanded] = useState(false);
  // A successful HTTP response may still contain invalid image bytes.
  const [failedSource, setFailedSource] = useState<string | null>(null);

  if (!source) {
    return null;
  }

  const label = alt || title || source;

  if (failed || failedSource === source) {
    return (
      <span
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/60 bg-muted px-2 py-1 text-xs text-muted-foreground"
        title={source}
      >
        <ImageOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  if (!resolved) {
    return <span className="my-2 block h-40 max-w-md animate-pulse rounded-xl border border-border/50 bg-muted" />;
  }

  return (
    <>
      <span className="not-prose my-3 block w-fit max-w-full overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      <button
        type="button"
        onClick={() => isBrowserLoadableSrc(source) ? setExpanded(true) : openFileInEditor(toWorkspacePath(source))}
        aria-label={isBrowserLoadableSrc(source) ? t('chat:misc.expandImage', { name: label }) : t('chat:generatedFiles.open', { name: label })}
        className="block max-w-full bg-muted/30 focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img
          src={resolved}
          alt={alt ?? ''}
          title={title}
          loading="lazy"
          onError={() => setFailedSource(source)}
          className="block max-h-80 max-w-full object-contain"
        />
      </button>
      <span className="flex items-center gap-3 border-t border-border px-3 py-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={source}>{alt || source.split('/').pop()}</span>
        <button type="button" className="rounded p-1 hover:bg-muted" onClick={() => setExpanded(true)} aria-label={t('chat:misc.expandImage', { name: label })}><Maximize2 size={15} /></button>
      </span>
      </span>
      {expanded && <ImageLightbox src={resolved} alt={label} onClose={() => setExpanded(false)} />}
    </>
  );
}
