// Each scene owns its clock. Aborting the stream lifetime also settles pending
// retry waits so callers can finish unwinding after the scene is gone.
export function createStreamScheduler(lifetime: AbortSignal) {
  type Timer = ReturnType<typeof globalThis.setTimeout>;
  const timeouts = new Set<Timer>();
  const intervals = new Set<ReturnType<typeof globalThis.setInterval>>();
  const frames = new Set<number>();

  lifetime.addEventListener(
    'abort',
    () => {
      timeouts.forEach((id) => globalThis.clearTimeout(id));
      intervals.forEach((id) => globalThis.clearInterval(id));
      frames.forEach((id) => globalThis.cancelAnimationFrame(id));
      timeouts.clear();
      intervals.clear();
      frames.clear();
    },
    { once: true },
  );

  function listen(target: EventTarget, event: string, handler: EventListener) {
    target?.addEventListener?.(event, handler, { signal: lifetime });
  }
  function visibilityState() {
    // Without a document, keep timeouts and health probes running normally.
    return globalThis.document?.visibilityState || 'visible';
  }

  function setTimeout(fn: () => void, ms: number) {
    if (lifetime.aborted) return null;
    const id = globalThis.setTimeout(() => {
      timeouts.delete(id);
      if (!lifetime.aborted) fn();
    }, ms);
    timeouts.add(id);
    return id;
  }

  function clearTimeout(id: Timer | null) {
    if (id === null) return;
    globalThis.clearTimeout(id);
    timeouts.delete(id);
  }

  function setInterval(fn: () => void, ms: number) {
    if (lifetime.aborted) return null;
    const id = globalThis.setInterval(fn, ms);
    intervals.add(id);
    return id;
  }

  function clearInterval(id: ReturnType<typeof setInterval>) {
    if (id === null) return;
    globalThis.clearInterval(id);
    intervals.delete(id);
  }

  function requestAnimationFrame(fn: () => void) {
    if (lifetime.aborted) return null;
    const id = globalThis.requestAnimationFrame(() => {
      frames.delete(id);
      if (!lifetime.aborted) fn();
    });
    frames.add(id);
    return id;
  }

  function cancelAnimationFrame(id: number) {
    globalThis.cancelAnimationFrame(id);
    frames.delete(id);
  }

  function sleepAbortable(ms: number, request?: AbortSignal) {
    const signal = request ? AbortSignal.any([lifetime, request]) : lifetime;
    return new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, ms);
      function abort() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  return {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame,
    cancelAnimationFrame,
    sleepAbortable,
    listen,
    visibilityState,
  };
}
