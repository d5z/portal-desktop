import type { WebContents, WebFrameMain } from 'electron';
import type { DesktopEvents } from '../../shared/host/ipc';

type DesktopEventTarget = Pick<WebContents, 'send' | 'isDestroyed'> & {
  readonly mainFrame: Pick<WebFrameMain, 'isDestroyed' | 'detached'>;
};

export function sendDesktopEvent<K extends keyof DesktopEvents>(
  target: DesktopEventTarget | undefined,
  channel: K,
  ...payload: DesktopEvents[K]
) {
  if (!target || target.isDestroyed()) return;
  // WebContents can outlive its renderer. Re-read the frame after each navigation.
  const frame = target.mainFrame;
  if (frame.isDestroyed() || frame.detached) return;
  target.send(channel, ...payload);
}
