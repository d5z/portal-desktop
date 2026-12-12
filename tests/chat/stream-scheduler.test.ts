import { afterEach, expect, it, vi } from 'vitest';
import { createStreamScheduler } from '../../desktop/renderer/chat/runtime/scheduler';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('releases pending frames, timers and retry waits when the scene is disposed', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  const scene = new AbortController();
  const clock = createStreamScheduler(scene.signal);
  const publish = vi.fn();
  clock.setTimeout(publish, 10);
  clock.setInterval(publish, 20);
  clock.requestAnimationFrame(publish);
  const retry = clock.sleepAbortable(1000, new AbortController().signal);

  scene.abort();
  await expect(retry).rejects.toMatchObject({ name: 'AbortError' });
  expect(clock.requestAnimationFrame(publish)).toBeNull();
  expect(clock.setTimeout(publish, 0)).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  expect(publish).not.toHaveBeenCalled();
});

it('stopping a request leaves the scene clock available for the next send', async () => {
  vi.useFakeTimers();
  const scene = new AbortController();
  const clock = createStreamScheduler(scene.signal);
  const request = new AbortController();
  const retry = clock.sleepAbortable(1000, request.signal);
  request.abort();
  await expect(retry).rejects.toMatchObject({ name: 'AbortError' });
  const next = clock.sleepAbortable(20);
  await vi.advanceTimersByTimeAsync(20);
  await next;
  expect(vi.getTimerCount()).toBe(0);
  scene.abort();
});
