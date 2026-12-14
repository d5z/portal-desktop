import { useLayoutEffect, useRef, type UIEvent } from 'react';
import type { WorkModel } from '../models/work';

export function useWorkScroll(work: WorkModel, peeking: boolean) {
  const detailRef = useRef<HTMLElement>(null);
  const viewKey = work.viewKey;
  const restoredScroll = useRef<{ view: string; elements: WeakSet<Element> }>(undefined);
  useLayoutEffect(() => {
    if (restoredScroll.current?.view !== viewKey)
      restoredScroll.current = { view: viewKey, elements: new WeakSet() };
    if (work.loading) return;
    const { elements } = restoredScroll.current;
    for (const node of detailRef.current?.querySelectorAll<HTMLElement>('[data-work-scroll]') ||
      []) {
      if (elements.has(node) || (peeking && node.closest('[data-work-under-peek]'))) continue;
      const surface = node.dataset.workScroll;
      const saved = work.viewScroll.get(viewKey + ':' + surface);
      if (surface === 'conversation' && saved && work.detailLoading) continue;
      elements.add(node);
      if (saved || surface !== 'conversation') node.scrollTo(saved?.left || 0, saved?.top || 0);
    }
  }, [viewKey, work, work.loading, work.snapshot, work.detailLoading, work.details, peeking]);
  function onScrollCapture(event: UIEvent<HTMLElement>) {
    const node = event.target;
    const restored = restoredScroll.current;
    if (
      node instanceof HTMLElement &&
      node.dataset.workScroll &&
      !node.closest('[data-work-under-peek]') &&
      restored?.view === viewKey &&
      restored.elements.has(node)
    )
      work.viewScroll.set(viewKey + ':' + node.dataset.workScroll, {
        top: node.scrollTop,
        left: node.scrollLeft,
      });
  }
  return { ref: detailRef, onScrollCapture };
}
