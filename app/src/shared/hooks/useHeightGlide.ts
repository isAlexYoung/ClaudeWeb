import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { useReducedMotion } from '@/shared/hooks/useReducedMotion';

/** The easing every height glide and its accompanying fades use. */
export const GLIDE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

type Memo = { height: number | null; width: number | null; animation: Animation | null };

/** Glides `outer` from the height it was last seen at to its current natural height. */
function glide(outer: HTMLElement, memo: Memo, reducedMotion: boolean, duration: number) {
  const running = memo.animation;
  // Mid-glide, start from where the element is drawn now so a quick reversal stays smooth.
  const from = running ? outer.getBoundingClientRect().height : memo.height;
  memo.animation = null;
  running?.cancel();
  const to = outer.getBoundingClientRect().height;
  memo.height = to;
  if (reducedMotion || from === null || Math.abs(from - to) < 1 || !outer.animate) {
    outer.style.overflow = '';
    return;
  }
  // Clip only while gliding, so focus rings and shadows inside are never cut off at rest.
  outer.style.overflow = 'hidden';
  const animation = outer.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration, easing: GLIDE_EASING });
  memo.animation = animation;
  const settle = () => {
    if (memo.animation !== animation) return;
    memo.animation = null;
    outer.style.overflow = '';
  };
  animation.addEventListener('finish', settle);
  animation.addEventListener('cancel', settle);
}

/**
 * Makes `outer` glide to its new height whenever the content in `inner`
 * changes height (results swapping, a list loading in), instead of jumping.
 * Width changes, such as resizing the window, are followed without
 * animation. `outer` keeps `height: auto`; the animation only runs on top.
 *
 * Both refs are callback refs, so they also work on elements that mount
 * later, such as the contents of a dialog. For a change that also alters
 * the width, call `prepare()` before it and `glideNow()` in a layout effect
 * after it.
 *
 * Used by the sidebar's search dialog, the Scheduled tasks page and the Code
 * home's usage card (through useCardSwapMotion).
 */
export function useHeightGlide<Outer extends HTMLElement, Inner extends HTMLElement>({ duration = 340 }: { duration?: number } = {}) {
  const [outer, setOuter] = useState<Outer | null>(null);
  const [inner, setInner] = useState<Inner | null>(null);
  const reducedMotion = useReducedMotion();
  // Read by the long-lived ResizeObserver, which should not be rebuilt when the preference changes.
  const reducedRef = useRef(reducedMotion);
  useLayoutEffect(() => { reducedRef.current = reducedMotion; }, [reducedMotion]);
  const memo = useRef<Memo>({ height: null, width: null, animation: null });

  const prepare = useCallback(() => {
    if (outer && !memo.current.animation) memo.current.height = outer.getBoundingClientRect().height;
  }, [outer]);

  const glideNow = useCallback(() => {
    if (outer) glide(outer, memo.current, reducedRef.current, duration);
  }, [outer, duration]);

  useLayoutEffect(() => {
    if (!outer || !inner) return undefined;
    const state = memo.current;
    state.height = outer.getBoundingClientRect().height;
    state.width = inner.getBoundingClientRect().width;
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const width = inner.getBoundingClientRect().width;
      if (state.width !== width) {
        // A resized window, or a change the caller glides itself; just remember where the element is.
        state.width = width;
        if (!state.animation) state.height = outer.getBoundingClientRect().height;
        return;
      }
      glide(outer, state, reducedRef.current, duration);
    });
    observer.observe(inner);
    return () => {
      observer.disconnect();
      const running = state.animation;
      state.animation = null;
      running?.cancel();
      outer.style.overflow = '';
    };
  }, [outer, inner, duration]);

  return { outerRef: setOuter, innerRef: setInner, outer, inner, prepare, glideNow };
}
