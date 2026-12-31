import { afterEach, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { registerDesktopUpdates } from '../../desktop/main/updates/desktop';
import * as installer from '../../desktop/main/updates/manual-installer';
import type { UpdateActivity, UpdateState } from '../../desktop/shared/host/system';

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '0.1.22' },
  net: { fetch: vi.fn() },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function desktop() {
  vi.useFakeTimers();
  const handlers = new Map<string, () => unknown>();
  const received: number[] = [];
  const window = {
    isDestroyed: () => false,
    setProgressBar: vi.fn(),
    webContents: {
      isDestroyed: () => false,
      mainFrame: { isDestroyed: () => false, detached: false },
      send(_channel: string, state: UpdateState) {
        if (state.activity?.phase === 'downloading') received.push(state.activity.received!);
      },
    },
  };
  const { updates } = registerDesktopUpdates({
    handle: (channel, handler) => handlers.set(channel, handler as () => unknown),
    exclusive: operation => operation(), directory: '.', errorLog: new ClientErrorLog('.'),
    window: () => window as unknown as BrowserWindow, isQuitting: () => false, shutdown: vi.fn(),
  });
  updates.state = { ...updates.state, phase: 'available', latestVersion: '0.2.0' };
  vi.spyOn(updates, 'downloadSource', 'get').mockReturnValue({
    downloadUrl: 'https://fixture/download', size: 100, sha256: 'a'.repeat(64),
  });
  const stage = vi.spyOn(installer, 'stageInstaller');
  function start() {
    let emit!: (progress: Omit<UpdateActivity, 'version'>) => void;
    let finish!: () => void, fail!: (error: Error) => void;
    stage.mockImplementationOnce((_dir, _version, _source, _exe, _fetch, options) => new Promise((resolve, reject) => {
      emit = options!.onProgress!;
      finish = () => resolve(Object.assign(async () => {}, { discard: async () => {} }));
      fail = reject;
    }));
    const done = handlers.get('beings:download-update')!();
    const chunk = (received: number) => emit({ phase: 'downloading', received, total: 100 });
    chunk(0);
    return { done, chunk, emit, finish, fail };
  }
  return { updates, received, bar: window.setProgressBar, start, cancel: handlers.get('beings:cancel-update')! };
}

it('publishes the first 30/100 bytes immediately, catches up during a pause and finishes without a stale update', async () => {
  const { start, updates, received, bar } = desktop();
  const download = start();
  vi.advanceTimersByTime(10);
  download.chunk(30);
  expect(received).toEqual([0, 30]);
  expect(bar).toHaveBeenLastCalledWith(0.3);
  download.chunk(40);
  vi.advanceTimersByTime(100);
  download.chunk(60);
  vi.advanceTimersByTime(100);
  expect(received).toEqual([0, 30, 60]);
  expect(bar).toHaveBeenLastCalledWith(0.6);
  vi.advanceTimersByTime(1000);
  expect(updates.state.activity?.received).toBe(60);
  download.chunk(75);
  download.chunk(85);
  download.chunk(100);
  expect(received).toEqual([0, 30, 60, 75, 100]);
  expect(bar).toHaveBeenLastCalledWith(1);
  download.emit({ phase: 'verifying' });
  vi.advanceTimersByTime(500);
  expect(updates.state.activity?.phase).toBe('verifying');
  download.finish();
  await download.done;
  expect(updates.state.activity?.phase).toBe('ready');
  expect(bar).toHaveBeenLastCalledWith(-1);
});

it.each(['failure', 'cancel'])('drops pending progress on %s and starts the retry with fresh bytes', async outcome => {
  const { start, cancel, updates, received, bar } = desktop();
  const first = start();
  first.chunk(30);
  first.chunk(55);
  if (outcome === 'cancel') {
    cancel();
    vi.advanceTimersByTime(300);
    first.chunk(70);
  }
  first.fail(new Error('interrupted'));
  if (outcome === 'failure') await expect(first.done).rejects.toThrow('interrupted');
  else await first.done;
  expect(updates.state.activity).toBeUndefined();
  expect(bar).toHaveBeenLastCalledWith(-1);
  const retry = start();
  retry.chunk(10);
  vi.advanceTimersByTime(500);
  expect(received).toEqual([0, 30, 0, 10]);
  expect(updates.state.activity?.received).toBe(10);
  retry.chunk(100);
  retry.finish();
  await retry.done;
  expect(updates.state.activity?.phase).toBe('ready');
});
