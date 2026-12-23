import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import type { DraftContent } from '../../shared/devices';
import { sendDesktopEvent } from '../app/events';
import type { RegisterHandler } from '../app/ipc';
import { t } from '../locales/portal';

export function registerDeviceDrafts(
  handle: RegisterHandler,
  window: () => BrowserWindow | null | undefined,
) {
  const pending = new Map<string, (accepted: boolean) => void>();
  handle('beings:answer-device-draft', (id, accepted) => {
    pending.get(id)?.(accepted === true);
  });
  return async (endpoint: string, scene: string, content: DraftContent, signal: AbortSignal) => {
    signal.throwIfAborted();
    const target = window()?.webContents;
    if (!target || target.isDestroyed()) throw new Error(t('draftUnavailable'));
    const id = randomUUID();
    let finish!: (accepted: boolean) => void;
    const reply = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const abort = () => finish(false);
    pending.set(id, finish);
    signal.addEventListener('abort', abort, { once: true });
    target.once('destroyed', abort);
    try {
      sendDesktopEvent(target, 'beings:device-draft', { id, endpoint, scene, content });
      if (!(await reply)) throw new Error(t('draftUnavailable'));
    } finally {
      pending.delete(id);
      signal.removeEventListener('abort', abort);
      target.off('destroyed', abort);
    }
  };
}
