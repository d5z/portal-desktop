import type { WebContents } from 'electron';
import type { DesktopEvents } from '../../shared/desktop-events';

export function sendDesktopEvent<K extends keyof DesktopEvents>(
  target: Pick<WebContents, 'send'> | undefined, channel: K, ...payload: DesktopEvents[K]
) {
  target?.send(channel, ...payload);
}
