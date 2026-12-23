import {
  powerMonitor,
  shell,
  systemPreferences,
  type BrowserWindow,
  type WebContents,
} from 'electron';
import type { RegisterHandler } from '../app/ipc';
import type { ApprovalDialogs } from '../chat/approval-dialogs';
import type { MediaStatus } from '../../shared/devices';
import { MAX_ATTACHMENT_BYTES } from '../../shared/files/attachments';
import { t } from '../locales/portal';

const settings = {
  win32: { microphone: 'ms-settings:privacy-microphone', camera: 'ms-settings:privacy-webcam' },
  darwin: {
    microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  },
};

export function registerRecording(
  handle: RegisterHandler,
  dialogs: ApprovalDialogs,
  window: () => BrowserWindow | null | undefined,
) {
  const denied = () => new Error(t('deviceDenied'));
  const cancel = (submission?: string) => {
    const active = dialogs.current();
    if (!active) return;
    const device = dialogs.media(active.id) ?? dialogs.native(active.id);
    if (device && (!submission || device.submission === submission))
      dialogs.answer(active.id, false);
  };
  const stop = () => cancel();
  powerMonitor.on('lock-screen', stop);
  powerMonitor.on('suspend', stop);
  handle('beings:request-recording', async (id, action): Promise<MediaStatus> => {
    const media = dialogs.media(id);
    if (!media) throw denied();
    const { source } = media.view;
    const platform = process.platform;
    if (platform !== 'win32' && platform !== 'darwin') return 'unavailable';
    const check = async () => {
      await media.recheck();
      if (dialogs.media(id) !== media) throw denied();
    };
    if (action === 'settings' && media.phase === 'denied') {
      media.phase = 'opening';
      await check();
      try {
        await shell.openExternal(settings[platform][source]);
        return (media.phase = 'waiting');
      } catch {
        return (media.phase = 'denied');
      }
    }
    if (
      !(action === 'start' && media.phase === undefined) &&
      !(action === 'check' && (media.phase === 'waiting' || media.phase === 'unknown'))
    )
      throw denied();
    media.phase = 'checking';
    await check();
    let status: ReturnType<typeof systemPreferences.getMediaAccessStatus>;
    try {
      status = systemPreferences.getMediaAccessStatus(source);
      if (status === 'not-determined' && platform === 'darwin' && action === 'start') {
        // Leave time to check again in the same approval. Never repeat the OS prompt.
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await Promise.race([
            systemPreferences.askForMediaAccess(source),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), 15_000);
            }),
          ]);
          if (result === undefined) return (media.phase = 'unknown');
          status = result ? 'granted' : 'denied';
        } finally {
          clearTimeout(timer);
        }
      }
    } catch {
      return (media.phase = 'unknown');
    }
    if (status !== 'granted')
      return (media.phase = status === 'not-determined' ? 'unknown' : status);
    await check();
    media.phase = 'armed';
    return 'granted';
  });
  handle('beings:finish-recording', async (id, bytes) => {
    const media = dialogs.media(id);
    if (
      !media ||
      media.phase !== 'recording' ||
      !(bytes instanceof Uint8Array) ||
      !bytes.length ||
      bytes.length > MAX_ATTACHMENT_BYTES
    )
      throw denied();
    media.phase = 'checking';
    await media.recheck();
    if (dialogs.media(id) !== media) throw denied();
    media.bytes = Uint8Array.from(bytes);
    dialogs.answer(id, true);
  });
  return {
    cancel,
    allow(contents: WebContents, types: string[]) {
      const active = dialogs.current();
      const owner = window();
      if (!active?.media || !owner?.isFocused() || contents !== owner.webContents) return false;
      const media = dialogs.media(active.id);
      if (
        !media ||
        media.phase !== 'armed' ||
        types.length !== 1 ||
        types[0] !== (media.view.source === 'microphone' ? 'audio' : 'video')
      )
        return false;
      try {
        media.current();
      } catch {
        return false;
      }
      media.phase = 'recording';
      return true;
    },
  };
}
