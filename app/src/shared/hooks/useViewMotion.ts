import { useEffect, useLayoutEffect, useRef } from 'react';

import { useReducedMotion } from '@/shared/hooks/useReducedMotion';

type ViewMotionOptions = {
  /** Directional workspace mode ('chat' vs 'project'); mode switches play a slow-in/slow-out slide. */
  mode?: 'chat' | 'project';
  /** Directional horizontal offset in px for panel transitions (skips initial mount; animates on identity change). */
  slide?: number;
  /** Skips WAAPI fade while a page-level CSS enter/return animation is active on the same element. */
  disabled?: boolean;
};

const MODE_MOTION_MS = 380;
const PANEL_SLIDE_MS = 360;
const MODE_MOTION_EASE = 'cubic-bezier(0.42, 0, 0.18, 1)';

/** Softens workspace/settings view changes without keying or remounting their live contents. */
export function useViewMotion(identity: string, options?: ViewMotionOptions) {
  const ref = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const mode = options?.mode;
  const slide = options?.slide;
  const disabled = options?.disabled ?? false;
  const previousIdentityRef = useRef(identity);
  const previousModeRef = useRef(mode);
  const modeAnimationRef = useRef<Animation | null>(null);
  const modeAnimationUntilRef = useRef(0);

  useEffect(() => {
    if (!reducedMotion) return;
    modeAnimationRef.current?.cancel();
    modeAnimationRef.current = null;
    modeAnimationUntilRef.current = 0;
  }, [reducedMotion]);

  useEffect(() => () => {
    modeAnimationRef.current?.cancel();
    modeAnimationRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const identityChanged = previousIdentityRef.current !== identity;
    previousIdentityRef.current = identity;
    const modeChanged = mode !== undefined && previousModeRef.current !== mode;
    previousModeRef.current = mode;
    const element = ref.current;
    if (!element?.animate || reducedMotion || disabled) return;

    if (modeChanged) {
      modeAnimationRef.current?.cancel();
      const offset = mode === 'project' ? 24 : -24;
      const animation = element.animate([
        { opacity: 0, transform: `translate3d(${offset}px, 0, 0) scale(0.992)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ], { duration: MODE_MOTION_MS, easing: MODE_MOTION_EASE });
      modeAnimationRef.current = animation;
      modeAnimationUntilRef.current = performance.now() + MODE_MOTION_MS;
      return;
    }

    if (slide !== undefined) {
      if (!identityChanged) return;
      const animation = element.animate([
        { opacity: 0, transform: `translate3d(${slide}px, 0, 0) scale(0.992)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ], { duration: PANEL_SLIDE_MS, easing: MODE_MOTION_EASE });
      return () => animation.cancel();
    }

    // Do not cut short an in-flight Chat/Code mode glide when the restored session resolves a tick later.
    if (performance.now() < modeAnimationUntilRef.current) return;

    const animation = element.animate([
      { opacity: 0.65 },
      { opacity: 1 },
    ], { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    return () => animation.cancel();
  }, [identity, mode, slide, disabled, reducedMotion]);

  return ref;
}
