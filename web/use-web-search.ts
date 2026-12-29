import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { WebSearchResult } from './search';

export function useWebSearch(request: (query: string) => void) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<WebSearchResult>();
  const [position, setPosition] = useState<{ sceneId: string; seq: number }>();
  const scrollTop = useRef(0);
  const body = useRef<HTMLDivElement>(null);

  const changeQuery = (value: string) => {
    scrollTop.current = 0;
    setPosition(undefined);
    setResult(undefined);
    setQuery(value);
  };
  const close = () => {
    scrollTop.current = body.current?.scrollTop ?? 0;
    setPosition(undefined);
    setOpen(false);
  };
  const select = (sceneId: string, seq: number) => {
    scrollTop.current = body.current?.scrollTop ?? 0;
    setPosition({ sceneId, seq });
    setOpen(false);
  };

  // Dialog.showModal() focuses the search field before this parent layout effect.
  useLayoutEffect(() => {
    if (!open || !body.current) return;
    body.current.scrollTop = scrollTop.current;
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
