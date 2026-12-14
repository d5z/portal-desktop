import type { RefObject } from 'react';
import useEventListener from 'ahooks/es/useEventListener';

export function useOutsideDismiss(
  open: boolean,
  surface: RefObject<HTMLElement | null>,
  close: () => void,
  trigger?: HTMLElement,
  owner = document,
) {
  useEventListener(
    'pointerdown',
    (event) => {
      const target = event.target as Node | null;
      if (target && !surface.current?.contains(target) && !trigger?.contains(target)) close();
    },
    { target: owner, capture: true, enable: open },
  );
  // Pointer events in the embedded chat do not reach the owning document.
  useEventListener('blur', () => close(), { target: owner.defaultView ?? window, enable: open });
}

/** Closed menus own no dismissal listeners. Callback changes do not rebind them. */
export function useMenuDismiss(
  open: boolean,
  menu: RefObject<HTMLElement | null>,
  close: () => void,
  onScroll: (event: Event) => void,
  trigger?: HTMLElement,
  owner = document,
) {
  useOutsideDismiss(open, menu, close, trigger, owner);
  useEventListener('scroll', onScroll, {
    target: owner,
    capture: true,
    passive: true,
    enable: open,
  });
  useEventListener('resize', () => close(), {
    target: owner.defaultView ?? window,
    enable: open && owner === document,
  });
}
