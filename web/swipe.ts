import { useEffect, useEffectEvent } from 'react';

// Leave vertical scrolling, selections and horizontally scrolling controls to the browser.
export function useSwipe(
  surface: string,
  enabled: boolean,
  swipe: (direction: 'left' | 'right') => void,
) {
  const finish = useEffectEvent(swipe);
  useEffect(() => {
    if (!enabled) return;
    let start: Touch | undefined;
    const reset = () => {
      start = undefined;
    };
    const begin = (event: TouchEvent) => {
      reset();
      const target = event.target;
      if (
        event.touches.length !== 1 ||
        !(target instanceof Element) ||
        !target.closest(surface) ||
        target.closest(
          'input, textarea, select, [contenteditable=true], [role=slider], pre, table, video, canvas, .ui-segments, [data-no-swipe]',
        )
      )
        return;
      if (document.querySelector('dialog[open]') && !target.closest('dialog[open]')) return;
      for (let el: Element | null = target; el && !el.matches(surface); el = el.parentElement) {
        if (
          el.scrollWidth > el.clientWidth + 2 &&
          /auto|scroll/.test(getComputedStyle(el).overflowX)
        )
          return;
      }
      start = event.touches[0];
    };
    const move = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      const dy = Math.abs(touch.clientY - start.clientY);
      if (dy > 12 && dy > Math.abs(touch.clientX - start.clientX)) reset();
    };
    const end = (event: TouchEvent) => {
      const from = start;
      reset();
      const to = event.changedTouches[0];
      if (
        !from ||
        !to ||
        from.identifier !== to.identifier ||
        window.getSelection()?.type === 'Range'
      )
        return;
      const dx = to.clientX - from.clientX;
      if (Math.abs(dx) >= 56 && Math.abs(dx) > Math.abs(to.clientY - from.clientY) * 2)
        finish(dx < 0 ? 'left' : 'right');
    };
    const controller = new AbortController();
    const options = { passive: true, signal: controller.signal };
    document.addEventListener('touchstart', begin, options);
    document.addEventListener('touchmove', move, options);
    document.addEventListener('touchend', end, options);
    document.addEventListener('touchcancel', reset, options);
    return () => controller.abort();
  }, [surface, enabled]);
}
