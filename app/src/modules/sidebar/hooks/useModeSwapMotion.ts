import { useLayoutEffect, useRef } from 'react';

import { useReducedMotion } from '@/shared/hooks/useReducedMotion';
import type { WorkspaceMode } from '@/shared/types';

/**
 * Used by IntegratedSidebar: when the Chat/Code mode changes, the sidebar's
 * entries and conversation list slide in from the side of the mode chosen
 * (Code is to the right of Chat) and fade in. Nothing remounts: the
 * animation runs on the existing element, so open menus and scroll stay.
 */
const MODE_ORDER: Record<WorkspaceMode, number> = { chat: 0, project: 1, research: 2 };

export function useModeSwapMotion(mode: WorkspaceMode) {
  const ref = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  // The mode the last animation ran for; the first render does not animate.
  const previousMode = useRef(mode);

  useLayoutEffect(() => {
    const prev = previousMode.current;
    if (prev === mode) return undefined;
    previousMode.current = mode;
    const element = ref.current;
    if (!element?.animate || reducedMotion) return undefined;
    const offset = MODE_ORDER[mode] >= MODE_ORDER[prev] ? 16 : -16;
    const animation = element.animate([
      { opacity: 0, transform: `translate3d(${offset}px, 0, 0)` },
      { opacity: 1, transform: 'translate3d(0, 0, 0)' },
    ], { duration: 360, easing: 'cubic-bezier(0.42, 0, 0.18, 1)' });
    return () => animation.cancel();
  }, [mode, reducedMotion]);

  return ref;
}
