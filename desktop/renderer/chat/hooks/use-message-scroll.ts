import type { Virtualizer } from '@tanstack/react-virtual';
import useEventListener from 'ahooks/es/useEventListener';
import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent,
  type RefObject,
  type TouchEvent,
  type WheelEvent,
} from 'react';
import type { ChatItem } from '../models/chat';
import { firstAfter } from '../models/scroll-position';

/** One controller owns bottom-follow and reading-position compensation. */
export function useMessageScroll(
  items: ChatItem[],
  container: RefObject<HTMLDivElement | null>,
  elements: RefObject<Map<string, HTMLDivElement>>,
  composer: RefObject<HTMLDivElement | null>,
  scrollLock: RefObject<boolean>,
) {
  const viewport = useRef<Virtualizer<HTMLDivElement, HTMLDivElement, string> | null>(null);
  const pending = useRef<{ id: string; show: (node: HTMLDivElement) => void } | null>(null);
  const remaining = useRef(0);
  const ordered = useRef<HTMLDivElement[]>([]);
  const snapshot = useRef({ away: false, count: 0 }),
    listeners = useRef(new Set<() => void>());
  const subscribe = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  const getSnapshot = useCallback(() => snapshot.current, []);
  const publish = useCallback(() => {
    const el = container.current;
    if (!el) return;
    const viewportBottom = el.getBoundingClientRect().top + el.clientHeight;
    const bottom = Math.min(
      viewportBottom,
      composer.current?.getBoundingClientRect().top ?? viewportBottom,
    );
    // Bottom padding is not unread content; show the shortcut only when the
    // timeline extends below the visible area above the composer.
    let tail = el.lastElementChild;
    while (tail?.matches('.chat-queue-slot:empty, .chat-approval-slot:empty'))
      tail = tail.previousElementSibling;
    const away =
      el.clientHeight > 0 &&
      el.scrollHeight - el.scrollTop - el.clientHeight > 2 &&
      (tail?.getBoundingClientRect().bottom ?? 0) > bottom + 2;
    const count = away
      ? remaining.current +
        ordered.current.length -
        firstAfter(
          ordered.current.length,
          bottom + 2,
          (index) => ordered.current[index].getBoundingClientRect().bottom,
        )
      : 0;
    if (snapshot.current.away === away && snapshot.current.count === count) return;
    snapshot.current = { away, count };
    listeners.current.forEach((listener) => listener());
  }, [container, composer]);
  const observedTop = useRef<number | null>(null),
    frame = useRef(0);
  const touchY = useRef(0);
  const remainder = useRef(0);
  const reading = useRef<{
    id: string | undefined;
    node: Element;
    offset: number;
    scrollTop: number;
    width: number;
    preview?: { following: boolean };
  } | null>(null);
  const remember = useCallback(() => {
    const el = container.current;
    if (!el) return;
    if (scrollLock.current) {
      reading.current = null;
      return;
    }
    const top = el.getBoundingClientRect().top;
    const boundary = top + parseFloat(getComputedStyle(el).scrollPaddingTop) + 1;
    const rows = ordered.current;
    const index = firstAfter(rows.length, boundary, (i) => rows[i].getBoundingClientRect().bottom);
    let row = rows[index];
    let node: Element | undefined = row;
    // Anchor the visible block inside a long reply, not its offscreen beginning.
    // Treat media/attachment cards as atomic boxes so hidden <audio> elements or
    // horizontal flex controls never corrupt vertical block lookup.
    const atomicSelector =
      'p,pre,li,h1,h2,h3,h4,h5,h6,blockquote,table,hr,button,img,video,audio,canvas,.attachment-audio-card,.attachment-card,.attachment-image-card,.photo-grid,[data-slot="file-card"]';
    if (node?.hasAttribute('data-message-id') && node.getBoundingClientRect().top < boundary) {
      let anchor: Element = node.querySelector('.message-bubble-body') || node;
      while (anchor.children.length && !anchor.matches(atomicSelector)) {
        const children: HTMLCollection = anchor.children;
        let child: Element | undefined;
        if (children.length > 16) {
          const candidate =
            children[
              firstAfter(
                children.length,
                boundary,
                (index) => children[index].getBoundingClientRect().bottom,
              )
            ];
          if (candidate && candidate.getBoundingClientRect().height > 0) child = candidate;
        }
        if (!child) {
          for (let index = 0; index < children.length; index++) {
            const rect = children[index].getBoundingClientRect();
            if (rect.height > 0 && rect.bottom > boundary) {
              child = children[index];
              break;
            }
          }
        }
        if (!child) break;
        anchor = child;
      }
      // A clipped placeholder is replaced when the attachment list arrives.
      // Preserve the next visible reply instead of anchoring to transient DOM.
      const next = rows[index + 1];
      if (
        next &&
        anchor.closest('.attachment-fallback, .attachment-deferred') &&
        next.getBoundingClientRect().top <
          (composer.current?.getBoundingClientRect().top ?? top + el.clientHeight)
      ) {
        row = next;
        node = next;
      } else node = anchor;
    }
    const id =
      row?.getAttribute('data-message-id') ?? row?.getAttribute('data-row-id') ?? undefined;
    const offset = node ? node.getBoundingClientRect().top - top : el.clientHeight;
    reading.current =
      node && offset < el.clientHeight
        ? { id, node, offset, scrollTop: el.scrollTop, width: el.clientWidth }
        : null;
  }, [container, composer, scrollLock]);
  const releaseAnchor = useCallback(() => {
    // Explicit navigation replaces both the reading position and any pending
    // programmatic scroll event, before its highlight/history render commits.
    pending.current = null;
    reading.current = null;
    remainder.current = 0;
    observedTop.current = null;
  }, []);
  const layout = useCallback(
    (source: 'scroll' | 'resize' | 'drawer' = 'resize') => {
      const el = container.current;
      if (!el || !el.clientWidth || !el.clientHeight) return;
      const floor = Math.max(0, el.scrollHeight - el.clientHeight);
      // Like Harness, record our writes separately from reader movement. Browser
      // clamping after shrink and delayed scroll events must not cancel following.
      const delta =
        observedTop.current === null ? 0 : el.scrollTop - Math.min(observedTop.current, floor);
      const saved = reading.current;
      // Drawer measurement briefly hides the panel. Chrome may clamp scrollTop
      // to the wider layout's floor before the first animation frame restores the width.
      const reflow = source === 'drawer' || (saved && saved.width !== el.clientWidth);
      const moved = !reflow && Math.abs(delta) > 0.5;
      const preview = !moved && saved?.node.isConnected && saved.preview;
      if (moved) {
        // Even a one-pixel upward gesture releases the live tail.
        scrollLock.current = delta > 0 && floor - el.scrollTop <= 2;
      }
      if (preview && source === 'drawer') scrollLock.current = false;
      if (scrollLock.current) {
        remainder.current = 0;
        if (source !== 'scroll' || !moved) el.scrollTop = floor;
      } else if (saved?.node.isConnected) {
        // Content-space movement excludes concurrent user scrolling. Native
        // overflow anchoring is disabled so this shift is applied exactly once.
        // A wider chat can clamp scrollTop before ResizeObserver runs. In that
        // case restore the screen offset directly instead of counting the clamp
        // as reader movement and applying the layout delta a second time.
        const clamped =
          observedTop.current !== null &&
          observedTop.current > floor &&
          Math.abs(el.scrollTop - floor) < 1;
        const shift =
          saved.node.getBoundingClientRect().top -
          el.getBoundingClientRect().top -
          saved.offset +
          (reflow || clamped ? 0 : el.scrollTop - saved.scrollTop);
        // scrollTop can round to device pixels. Carry only the unapplied
        // fraction so repeated row measurements don't accumulate drift.
        const target = Math.max(0, Math.min(floor, el.scrollTop + shift + remainder.current));
        if (Math.abs(target - el.scrollTop) > 0.5) el.scrollTop = target;
        remainder.current = target - el.scrollTop;
      } else remainder.current = 0;
      observedTop.current = el.scrollTop;
      // Keep the clicked control through every frame of the drawer animation.
      // Picking the top paragraph again can lose several screens of wrapped text.
      // The window may resize or the reader may open a second link in the same drawer.
      const restored =
        preview &&
        source === 'drawer' &&
        !document.querySelector('[data-chat-preview]:not([hidden])');
      if (preview && !restored) {
        saved.scrollTop = el.scrollTop;
        saved.width = el.clientWidth;
        remainder.current = 0;
      } else {
        if (restored && preview.following && floor - el.scrollTop <= 2) scrollLock.current = true;
        remember();
      }
      publish();
    },
    [container, remember, publish, scrollLock],
  );
  const schedule = useCallback(() => {
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        layout();
      });
  }, [layout]);
  function navigate(id: string, show: (node: HTMLDivElement) => void) {
    releaseAnchor();
    scrollLock.current = false;
    const node = elements.current.get(id);
    if (node) {
      show(node);
      // Match commitRange's deferred jump. Capture the new reading position
      // before the next virtual row measurement can move the target.
      layout();
      return true;
    }
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) return false;
    pending.current = { id, show };
    const offset = viewport.current?.getOffsetForIndex(index, 'start');
    if (offset && container.current) container.current.scrollTop = offset[0];
    return true;
  }
  function commitRange(start: number, end: number, beforeShift?: number) {
    // Only the virtualizer's prefix shift belongs to the anchor. The user
    // may also have scrolled since the last recorded position.
    if (beforeShift !== undefined && container.current) {
      const shift = container.current.scrollTop - beforeShift;
      if (reading.current) reading.current.scrollTop += shift;
      if (observedTop.current !== null) observedTop.current += shift;
    }
    remaining.current = 0;
    for (let i = end; i < items.length; i++) if (items[i].kind === 'message') remaining.current++;
    ordered.current = items.slice(start, end).flatMap((item) => {
      if (item.kind !== 'message') return [];
      // A jump can land entirely in archived rows. Their keyed wrappers
      // survive replacing the placeholders while a previous page arrives.
      const node = item.archived
        ? viewport.current?.elementsCache.get(item.id)
        : elements.current.get(item.id);
      return node ? [node] : [];
    });
    const target = pending.current && elements.current.get(pending.current.id);
    if (target && pending.current) {
      const { show } = pending.current;
      // The estimated jump may have anchored a placeholder before the
      // requested bubble mounted. Its position must not undo the final jump.
      releaseAnchor();
      show(target);
    }
    // Preserve a surviving anchor before the next scroll event. On large
    // jumps the old node is gone, so measure the new range once per frame.
    if (
      beforeShift !== undefined ||
      target ||
      scrollLock.current ||
      reading.current?.node.isConnected
    )
      layout();
    else schedule();
  }
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    // Settle stream, image, composer and viewport growth before paint.
    const observer = new ResizeObserver(() => layout());
    const observed = new Set<Element>();
    const observe = () => {
      observer.observe(el);
      for (const child of observed)
        if (child.parentElement !== el) {
          observer.unobserve(child);
          observed.delete(child);
        }
      for (const child of el.children)
        if (!observed.has(child)) {
          observed.add(child);
          observer.observe(child, { box: 'border-box' });
        }
      schedule();
    };
    const mutation = new MutationObserver((records) => {
      // Offscreen rows don't get resize events when switching between bubbles
      // and flow. Forget their old heights and measure the mounted rows again.
      const list = viewport.current;
      if (list && records.some((record) => record.type === 'attributes')) {
        list.measure();
        for (const row of list.elementsCache.values())
          if (row.isConnected) list.measureElement(row);
      }
      observe();
    });
    mutation.observe(el, { childList: true });
    const layoutHost = el.closest('[data-chat-layout]') ?? el.closest('.chat-root');
    if (layoutHost) mutation.observe(layoutHost, { attributeFilter: ['data-chat-layout'] });
    observe();
    return () => {
      observer.disconnect();
      mutation.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [container, schedule, layout]);
  useEventListener('beings:drawer-motion', () => layout('drawer'));
  useEventListener(
    'keydown',
    (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.target instanceof HTMLElement) ||
        event.target.closest('input,textarea,select,[contenteditable=true],[role=menu]')
      )
        return;
      if (
        ['PageUp', 'Home', 'ArrowUp'].includes(event.key) ||
        (event.key === ' ' && event.shiftKey && !event.target.closest('button'))
      ) {
        scrollLock.current = false;
        remember();
      }
    },
    { target: container },
  );
  return {
    container,
    viewport,
    get readingId() {
      return reading.current?.id;
    },
    commitRange,
    navigate,
    scrollLock,
    releaseAnchor,
    subscribe,
    getSnapshot,
    onClickCapture(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      const node = event.target.closest(
        'a[href], [data-slot="file-card-open"], [data-slot="home-file-link"], .chat-local-file-link, .attachment-file-main',
      );
      const row = node?.closest<HTMLElement>('#chat-frame [data-row-id]');
      const el = container.current;
      if (node && row && el) {
        observedTop.current = el.scrollTop;
        remainder.current = 0;
        reading.current = {
          id: row.dataset.rowId,
          node,
          offset: node.getBoundingClientRect().top - el.getBoundingClientRect().top,
          scrollTop: el.scrollTop,
          width: el.clientWidth,
          preview: reading.current?.preview ?? { following: scrollLock.current },
        };
        return;
      }
      if (
        !event.target.closest(
          '.run-activity summary, [data-work-plan] button, [data-work-proposal] button',
        )
      )
        return;
      // Focusing a control can scroll the row before its scroll event fires.
      // Anchor the current viewport before expanding or collapsing the card.
      scrollLock.current = false;
      observedTop.current = container.current?.scrollTop ?? null;
      remember();
    },
    onWheel(event: WheelEvent) {
      if (event.deltaY >= 0 || !scrollLock.current) return;
      scrollLock.current = false;
      remember();
    },
    onTouchStart(event: TouchEvent) {
      touchY.current = event.touches[0].clientY;
    },
    onTouchMove(event: TouchEvent) {
      const y = event.touches[0].clientY;
      if (y > touchY.current && scrollLock.current) {
        scrollLock.current = false;
        remember();
      }
      touchY.current = y;
    },
    onScroll() {
      layout('scroll');
    },
  };
}
