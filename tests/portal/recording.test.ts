import { afterEach, expect, it, vi } from 'vitest';
import { powerMonitor, shell, systemPreferences, type BrowserWindow } from 'electron';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { registerRecording } from '../../desktop/main/portal/recording';
import type { DesktopRequests } from '../../desktop/shared/host/ipc';
import type { ApprovalPrompt } from '../../desktop/main/chat/tool-approval';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    powerMonitor: new EventEmitter(),
    shell: { openExternal: vi.fn() },
    systemPreferences: {
      askForMediaAccess: vi.fn(),
      getMediaAccessStatus: vi.fn(),
    },
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useRealTimers();
  powerMonitor.removeAllListeners();
});
function fixture() {
  const dialogs = new ApprovalDialogs(() => {});
  const owner = { webContents: {}, isFocused: () => true } as unknown as BrowserWindow;
  const methods: Partial<DesktopRequests> = {};
  const recording = registerRecording(
    (channel, handler) => {
      Object.assign(methods, { [channel]: handler });
    },
    dialogs,
    () => owner,
  );
  const media: NonNullable<ApprovalPrompt['media']> = {
    submission: 'active',
    view: { source: 'microphone', appName: 'client' },
    current: vi.fn(),
    recheck: vi.fn(async () => {}),
  };
  const reply = dialogs.request({
    media,
    title: 'title',
    message: 'task',
    detail: '',
    signal: new AbortController().signal,
  });
  const id = dialogs.current()!.id;
  return {
    recording,
    owner,
    reply,
    media,
    id,
    request: methods['beings:request-recording']!,
    finish: methods['beings:finish-recording']!,
  };
}

it('requires the active shell, exact source, a live task and one user decision', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  const { owner, recording, id, request, reply, finish, media } = fixture();
  const allow = (...types: string[]) => recording.allow(owner.webContents, types);
  expect(allow('audio')).toBe(false);
  vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted');
  await expect(request('wrong', 'start')).rejects.toThrow();
  await expect(request(id, 'settings')).rejects.toThrow();
  expect(shell.openExternal).not.toHaveBeenCalled();
  expect(await request(id, 'start')).toBe('granted');
  await expect(request(id, 'start')).rejects.toThrow();
  await expect(finish(id, new Uint8Array([1]))).rejects.toThrow();
  expect(allow('audio', 'video')).toBe(false);
  expect(allow('video')).toBe(false);
  expect(recording.allow({} as typeof owner.webContents, ['audio'])).toBe(false);
  expect(allow('audio')).toBe(true);
  expect(allow('audio')).toBe(false);
  recording.cancel('another');
  await finish(id, new Uint8Array([2, 3]));
  expect(await reply).toBe(true);
  expect(media.bytes).toEqual(new Uint8Array([2, 3]));
  await expect(finish(id, new Uint8Array([1]))).rejects.toThrow();
});

it('rechecks the active submission after the native permission prompt', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  const { owner, recording, id, request, reply, media } = fixture();
  vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('not-determined');
  vi.mocked(systemPreferences.askForMediaAccess).mockImplementation(async () => {
    recording.cancel(media.submission);
    return true;
  });
  await expect(request(id, 'start')).rejects.toThrow();
  expect(await reply).toBe(false);
  expect(recording.allow(owner.webContents, ['audio'])).toBe(false);
  expect(media.bytes).toBeUndefined();
});

it('does not arm a late system reply after a lock or repeat a timed out prompt', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  vi.useFakeTimers();
  const { owner, recording, id, request, reply } = fixture();
  vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('not-determined');
  let grant!: (value: boolean) => void;
  vi.mocked(systemPreferences.askForMediaAccess).mockImplementation(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  const pending = request(id, 'start');
  await vi.advanceTimersByTimeAsync(16000);
  expect(await pending).toBe('unknown');
  expect(await request(id, 'check')).toBe('unknown');
  expect(systemPreferences.askForMediaAccess).toHaveBeenCalledOnce();
  powerMonitor.emit('lock-screen');
  grant(true);
  expect(await reply).toBe(false);
  expect(recording.allow(owner.webContents, ['audio'])).toBe(false);
});
