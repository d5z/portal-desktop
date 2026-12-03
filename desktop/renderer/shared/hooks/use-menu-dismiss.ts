import type { RefObject } from 'react';
import useEventListener from 'ahooks/es/useEventListener';

export function useOutsideDismiss(open: boolean, surface: RefObject<HTMLElement | null>, close: () => void, trigger?: HTMLElement) {
  useEventListener('pointerdown', event => {
    if (event.target instanceof Node && !surface.current?.contains(event.target) && !trigger?.contains(event.target)) close();
  }, { target: document, capture: true, enable: open });
  // Pointer events in the embedded chat do not reach the owning document.
  useEventListener('blur', () => close(), { enable: open });
}

/** Closed menus own no dismissal listeners. Callback changes do not rebind them. */
export function useMenuDismiss(open: boolean, menu: RefObject<HTMLElement | null>, close: () => void, onScroll: (event: Event) => void, trigger?: HTMLElement) {
  useOutsideDismiss(open, menu, close, trigger);
  useEventListener('scroll', onScroll, { target: document, capture: true, passive: true, enable: open });
  useEventListener('resize', () => close(), { enable: open });
}
