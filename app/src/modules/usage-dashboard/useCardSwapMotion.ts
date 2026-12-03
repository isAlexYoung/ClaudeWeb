import { useLayoutEffect, useRef } from 'react';

import { GLIDE_EASING, useHeightGlide } from '@/shared/hooks/useHeightGlide';
import { useReducedMotion } from '@/shared/hooks/useReducedMotion';

const FADE_MS = 240;

/**
 * Used by UsageDashboard. When `view` changes (usage card ↔ project folders) the
 * card's height glides to the new layout, the parts marked `data-usage-swap`
 * fade up into place, and the collapse icon folds in. Later height changes
 * inside the same view (loading → data, switching tabs) glide too, through
 * useHeightGlide. Nothing remounts.
 *
 * Call `prepare()` right before changing `view`, so the glide starts from the
 * height the card is drawn at at that moment.
 */
export function useCardSwapMotion<Card extends HTMLElement, Body extends HTMLElement>(view: string) {
  const { outerRef: cardRef, innerRef: bodyRef, outer: card, prepare, glideNow } = useHeightGlide<Card, Body>();
  const reducedMotion = useReducedMotion();
  const previousView = useRef(view);

  useLayoutEffect(() => {
    if (previousView.current === view) return undefined;
    previousView.current = view;
    if (!card) return undefined;
    // The swap also changes the card's padding (and so the body's width), which the observer leaves alone.
    glideNow();
    if (reducedMotion) return undefined;
    const fades: Animation[] = [];
    card.querySelectorAll<HTMLElement>('[data-usage-swap]').forEach((part, index) => {
      if (!part.animate) return;
      fades.push(part.animate([
        { opacity: 0, transform: 'translateY(6px)' },
        { opacity: 1, transform: 'none' },
      ], { duration: FADE_MS, delay: 50 + index * 25, easing: GLIDE_EASING, fill: 'backwards' }));
    });
    // The toggle moves into the new layout; fold its chevrons in so the swap reads as one control changing state.
    const icon = card.querySelector<SVGElement>('.usage-collapse svg');
    if (icon?.animate) fades.push(icon.animate([
      { transform: 'scaleY(0.2)', opacity: 0.3 },
      { transform: 'none', opacity: 1 },
    ], { duration: 260, easing: GLIDE_EASING }));
    return () => fades.forEach((animation) => animation.cancel());
  }, [view, reducedMotion, card, glideNow]);

  return { cardRef, bodyRef, prepare };
}
