import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import { ClaudeWebUpdateAvailabilityContext } from '@/modules/settings/context/claudeWebUpdateAvailabilityContext';
import type { ClaudeWebUpdateCheck, ClaudeWebUpdateStatus } from '@/shared/types';
import { cn } from '@/shared/utils';

const CHECK_INTERVAL_MS = 30 * 60 * 1000;

/** Used by Sidebar to check for ClaudeWeb releases outside the Settings dialog. */
export function ClaudeWebUpdateAvailabilityProvider({ children }: { children: ReactNode }) {
  // Keeps the last successful check visible across settings tabs and transient network errors.
  const [offer, setOffer] = useState<ClaudeWebUpdateCheck | null>(null);
  const pending = useRef<Promise<ClaudeWebUpdateCheck> | null>(null);
  const lastAttempt = useRef(-Infinity);

  const checkOffer = useCallback(() => {
    if (!pending.current) {
      lastAttempt.current = Date.now();
      pending.current = api.claudewebUpdate.check()
        .then(readApiJson<ClaudeWebUpdateCheck>)
        .then((next) => {
          setOffer(next);
          return next;
        })
        .finally(() => { pending.current = null; });
    }
    return pending.current;
  }, []);
  const clearOffer = useCallback(() => setOffer(null), []);

  useEffect(() => {
    let active = true;
    let timer: number;
    const checkWhenDue = async () => {
      if (document.hidden) return;
      const remaining = CHECK_INTERVAL_MS - (Date.now() - lastAttempt.current);
      if (remaining > 0) {
        timer = window.setTimeout(onVisibilityChange, remaining);
        return;
      }
      lastAttempt.current = Date.now();
      try {
        const status = await readApiJson<ClaudeWebUpdateStatus>(await api.claudewebUpdate.status());
        if (!active) return;
        if (status.supported) await checkOffer();
        else clearOffer();
      } catch {
        // The existing update API and manual check show errors when requested.
      } finally {
        if (active) {
          window.clearTimeout(timer);
          timer = window.setTimeout(onVisibilityChange, CHECK_INTERVAL_MS);
        }
      }
    };
    const onVisibilityChange = () => {
      window.clearTimeout(timer);
      void checkWhenDue();
    };
    timer = window.setTimeout(onVisibilityChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [checkOffer, clearOffer]);

  const value = useMemo(() => ({ offer, checkOffer, clearOffer }), [offer, checkOffer, clearOffer]);
  return <ClaudeWebUpdateAvailabilityContext.Provider value={value}>{children}</ClaudeWebUpdateAvailabilityContext.Provider>;
}

/** Used in Sidebar and Settings navigation to mark an installable ClaudeWeb release. */
export function ClaudeWebUpdateDot({ className }: { className?: string }) {
  const { t } = useTranslation('settings');
  const availability = useContext(ClaudeWebUpdateAvailabilityContext);
  if (!availability?.offer?.newer.some((release) => release.compatible)) return null;
  const label = t('about.update.notification');
  return (
    <span className={cn('h-2 w-2 shrink-0 rounded-full bg-amber-500', className)} role="img" aria-label={label} title={label} />
  );
}
