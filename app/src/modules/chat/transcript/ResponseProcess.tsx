import { useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';

import ActivityIndicator from '@/modules/chat/transcript/ActivityIndicator';
import type { SessionActivity } from '@/shared/types';

/** Used by ChatMessagesPane for a whole response's reasoning, progress prose and tool groups. */
export function ResponseProcess({ running, children, activity }: {
  running: boolean;
  children: ReactNode;
  activity?: SessionActivity | null;
}) {
  const { t } = useTranslation('chat');
  // A live process starts expanded and the user's collapse choice survives every
  // streaming update. When the response finishes the process folds away, and a
  // new live turn starting in the same slot opens fresh.
  const [open, setOpen] = useState(running);
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    setOpen(running);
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
