import { useEffect, useState } from 'react';

import { api } from '@/shared/api';

type ClaudeDesktopStatus = 'checking' | 'notInstalled' | 'notReady' | 'ready' | 'checkFailed';

/** Used by Appearance settings and the workspace launcher to check the server's ClaudeDesktop installation. */
export function useClaudeDesktopStatus(enabled = true) {
  // Keep the latest check while the tab is open so a focus refresh does not flicker.
  const [status, setStatus] = useState<ClaudeDesktopStatus>('checking');

  useEffect(() => {
    if (!enabled) return;
    let request: AbortController | undefined;
    const refresh = async () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const response = await api.desktop.available(controller.signal);
        if (!response.ok) throw new Error('ClaudeDesktop status request failed');
        const { installed, available } = await response.json();
        if (controller.signal.aborted) return;
        if (available === true) setStatus('ready');
        else if (installed === false) setStatus('notInstalled');
        else if (installed === true) setStatus('notReady');
        else setStatus('checkFailed');
      } catch {
        if (!controller.signal.aborted) setStatus('checkFailed');
      }
    };

    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      request?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [enabled]);

  return status;
}
