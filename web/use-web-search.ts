import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { WebSearchResult } from './search';

export function useWebSearch(request: (query: string) => void) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<WebSearchResult>();
  const [position, setPosition] = useState<{ sceneId: string; seq: number }>();
  const anchor = useRef<{ hit: string; offset: number } | undefined>(undefined);
  const appliedTop = useRef(0);
  const body = useRef<HTMLDivElement>(null);

  const changeQuery = (value: string) => {
    anchor.current = undefined;
    setPosition(undefined);
    setResult(undefined);
    setQuery(value);
  };
  // Read the old layout before replacing rows. Ignore our own scroll and any
  // clamping caused by a shorter batch, even across a close during retry.
  function rememberScroll() {
    const list = body.current;
    if (!open || !list || list.scrollTop === appliedTop.current) return;
    const rows = list.querySelectorAll<HTMLElement>('[data-search-hit]');
    if (!rows.length) return;
    appliedTop.current = list.scrollTop;
    const top = list.getBoundingClientRect().top;
    anchor.current = undefined;
    if (!list.scrollTop) return;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) {
        anchor.current = { hit: row.dataset.searchHit!, offset: rect.top - top };
        break;
      }
    }
  }

  // While an error is visible, remember intentional scrolling before the
  // browser scrolls the retry control into view.
  const onManualScroll = useEffectEvent(rememberScroll);
  useLayoutEffect(() => {
    const list = body.current;
    if (!open || !result?.error || !list) return;
    const controller = new AbortController();
    const options = { signal: controller.signal, passive: true };
    const track = () => list.addEventListener('scroll', onManualScroll, { ...options, once: true });
    list.addEventListener('wheel', track, options);
    list.addEventListener('touchmove', track, options);
    list.addEventListener('keydown', track, options);
    list.addEventListener(
      'pointerup',
      (event) => {
        if (event.target === list) onManualScroll();
      },
      options,
    );
    return () => controller.abort();
  }, [open, result?.error]);

  const close = () => {
    rememberScroll();
    setPosition(undefined);
    setOpen(false);
  };
  const select = (sceneId: string, seq: number) => {
    rememberScroll();
    setPosition({ sceneId, seq });
    setOpen(false);
  };

  useLayoutEffect(() => {
    const list = body.current;
    if (!open || !list) return;
    const saved = anchor.current;
    if (saved) {
      const row = list.querySelector<HTMLElement>(`[data-search-hit="${CSS.escape(saved.hit)}"]`);
      if (row) {
        list.scrollTop +=
          row.getBoundingClientRect().top - list.getBoundingClientRect().top - saved.offset;
      } else if (result && !result.loading && !result.error) {
        // A completed search no longer contains this message.
        anchor.current = undefined;
        list.scrollTop = 0;
      }
    } else list.scrollTop = 0;
    appliedTop.current = list.scrollTop;
  }, [open, query, result]);

  // Dialog.showModal() focuses the search field before this parent layout effect.
  useLayoutEffect(() => {
    if (!open || !body.current) return;
    if (position)
      body.current.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus({
        preventScroll: true,
      });
  }, [open, position, query]);

  const requestIfNeeded = useEffectEvent(() => {
    if (!position || result?.loading) request(query);
  });
  useEffect(() => {
    if (open) requestIfNeeded();
  }, [open, query]);

  function receive(next: WebSearchResult) {
    // Revealing the retry button can scroll the list before its click.
    if (!result?.error || !next.loading) rememberScroll();
    // A restarted page scan sends an empty batch before catching up.
    setResult((previous) =>
      previous?.query === next.query &&
      next.loading &&
      next.entries.length < previous.entries.length
        ? previous
        : next,
    );
  }

  return { open, setOpen, query, changeQuery, result, receive, close, select, position, body };
}
