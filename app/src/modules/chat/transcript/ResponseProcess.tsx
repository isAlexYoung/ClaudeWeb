import { useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';

import ActivityIndicator from '@/modules/chat/transcript/ActivityIndicator';
import type { SessionActivity } from '@/shared/types';

/** Used by ChatMessagesPane for a whole response's reasoning, progress prose and tool groups. */
export function ResponseProcess({ running, children, activity, hasImages = false }: {
  hasImages?: boolean;
  running: boolean;
  children: ReactNode;
  activity?: SessionActivity | null;
}) {
  const { t } = useTranslation('chat');
  // Keep inline image rows visible after completion unless the reader collapsed them.
  const [open, setOpen] = useState(running || hasImages);
  // Only reset the reader's choice at a turn boundary, never on a stream tick.
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    setOpen(running || (hasImages && open));
  }
  const heading = <>
    <span>{t(running ? 'responseProcess.running' : 'responseProcess.label')}</span>
    {running && activity && <ActivityIndicator activity={activity} elapsedOnly />}
  </>;
  if (!children) return <div className="workspace-process-pending">{heading}</div>;
  return <details className="workspace-response-process" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{heading}<ChevronRight size={14} aria-hidden /></summary>
    <div className="workspace-response-process-content space-y-3">{children}</div>
  </details>;
}
