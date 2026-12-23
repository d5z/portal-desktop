import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { BrowserWindow, Tray } from 'electron';
import { t } from '../locales/portal';
import windowsInstaller from '../../windows-installer.json';
import { MAX_ATTACHMENT_BYTES } from '../../shared/files/attachments';
import { desktopActions } from '../../shared/devices';
import { nativeResource } from '../app/resources';
import { updateTrayMenu } from '../app/tray';
import type { WindowAccess } from './native-task';

export function windowAccess(
  getWindow: () => BrowserWindow | null | undefined,
  tray: () => Tray | null | undefined,
  show: () => void,
  log: (entry: object) => void,
): WindowAccess {
  return {
    async list(action, signal) {
      const child = spawn(
        nativeResource(windowsInstaller.desktopHelper),
        [action, String(process.pid), String(MAX_ATTACHMENT_BYTES)],
        {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          signal,
        },
      );
      // No window titles, user text, coordinates or exception messages in logs.
      const control = desktopActions[action] === 'inputControl';
      const trace = (stage: string, code?: number | null) => {
        if (control) log({ event: 'window-control', action, helper: child.pid, stage, code });
      };
      createInterface({ input: child.stderr }).on('line', (stage) => {
        if (
          ['check-target', 'restore', 'activate', 'focus', 'verify-control', 'position'].includes(
            stage,
          )
        )
          trace(stage);
      });
      const closed = new Promise<number | null>((resolve) => {
        child.once('error', () => resolve(null));
        child.stdin.once('error', () => resolve(null));
        child.once('close', (code) => {
          trace(signal.aborted ? 'cancelled' : 'exit', code);
          resolve(code);
        });
      });
      // The helper waits for one index after this UTF-8 line. Only an explicitly
      // approved capture can produce the binary PNG that follows it.
      const output = child.stdout[Symbol.asyncIterator]();
      let header = '';
      const decoder = new TextDecoder();
      while (!header.endsWith('\n')) {
        const part = await output.next();
        if (part.done) throw new Error();
        header += decoder.decode(part.value, { stream: true });
      }
      const labels: string[] = JSON.parse(header);
      trace(labels.length ? 'listed' : 'empty');
      async function controlResult() {
        const code = await closed;
        if (code === 2) return 'paused' as const;
        if (code === 3) return 'unverified' as const;
        if (code !== 0) throw new Error();
        if (action === 'clickEditor') return 'clicked' as const;
        if (action === 'typeText') return 'inserted' as const;
        return 'scrolled' as const;
      }
      return {
        labels,
        async run(index, view) {
          signal.throwIfAborted();
          // Only the reviewed payload crosses the private pipe. Never put text in argv.
          const region = action === 'captureRegion';
          const input = region
            ? { hint: t('regionHint') }
            : view.action === 'typeText'
              ? { text: view.text }
              : view.action === 'clickEditor'
                ? { xPercent: view.xPercent, yPercent: view.yPercent }
                : {};
          trace('approved');
          const owner = region ? getWindow() : undefined;
          if (owner?.isVisible()) {
            owner.hide();
            void closed.then(() => {
              if (!owner.isDestroyed()) owner.show();
            });
          }
          child.stdin.write(JSON.stringify({ index, ...input }) + '\n');
          if (control) {
            // Control emits no image data. Only a denied activation sends a
            // single M byte before the helper waits for the original target.
            const part = await output.next();
            if (part.done) return controlResult();
            if (part.value.toString() !== 'M') throw new Error();
            trace('manual');
            return controlResult;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for (;;) {
            const part = await output.next();
            if (part.done) break;
            size += part.value.length;
            if (size > MAX_ATTACHMENT_BYTES) throw new Error();
            chunks.push(part.value);
          }
          const exit = await closed;
          if (region && exit === 4) return 'cancelled';
          if (exit !== 0) throw new Error();
          if (!size) throw new Error();
          return {
            name: 'capture-' + Date.now() + '.png',
            mime: 'image/png',
            bytes: Uint8Array.from(Buffer.concat(chunks)),
          };
        },
      };
    },
    control(target, pause, stop) {
      const owner = tray();
      if (!owner || owner.isDestroyed()) throw new Error();
      updateTrayMenu(owner, show, { target, pause, stop });
      return () => {
        if (!owner.isDestroyed()) updateTrayMenu(owner, show);
      };
    },
  };
}
