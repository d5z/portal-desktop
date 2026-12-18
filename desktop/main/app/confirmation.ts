import type { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import type { ConfirmationAnswer, ConfirmationPrompt } from '../../shared/host/window';
import { sendDesktopEvent } from './events';
import type { RegisterHandler } from './ipc';

interface PendingConfirmation {
  prompt: ConfirmationPrompt & { id: string };
  resolve: (answer: ConfirmationAnswer) => void;
}

interface ConfirmationQueue {
  requests: PendingConfirmation[];
  finish: (request?: PendingConfirmation, answer?: ConfirmationAnswer) => void;
}

const pending = new WeakMap<BrowserWindow, ConfirmationQueue>();
const blocked = new WeakSet<BrowserWindow>();
const cancelled: ConfirmationAnswer = { response: -1, checkboxChecked: false };

export function setConfirmationsBlocked(window: BrowserWindow | null, block: boolean) {
  if (!window) return;
  if (!block) {
    blocked.delete(window);
    return;
  }
  blocked.add(window);
  cancelConfirmations(window);
}

export function cancelConfirmations(window: BrowserWindow) {
  pending.get(window)?.finish();
}

export function showConfirmation(
  window: BrowserWindow,
  prompt: ConfirmationPrompt,
  signal?: AbortSignal,
): Promise<ConfirmationAnswer> {
  if (
    signal?.aborted ||
    blocked.has(window) ||
    window.isDestroyed() ||
    window.webContents.isDestroyed() ||
    (prompt.buttons.length > 1 && !window.isVisible())
  )
    return Promise.resolve(cancelled);
  const contents = window.webContents;
  return new Promise((resolve) => {
    const abort = () => pending.get(window)?.finish(request);
    const request: PendingConfirmation = {
      prompt: { ...prompt, id: randomUUID() },
      resolve(answer) {
        signal?.removeEventListener('abort', abort);
        resolve(answer);
      },
    };
    signal?.addEventListener('abort', abort, { once: true });
    const active = pending.get(window);
    if (active) {
      active.requests.push(request);
      return;
    }

    // The front prompt belongs to this document. A navigation or shutdown cancels the entire queue.
    const requests = [request];
    const cancel = () => finish();
    const navigate = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (event.isMainFrame && !event.isSameDocument) cancel();
    };
    const finish = (target?: PendingConfirmation, answer = cancelled) => {
      const index = target ? requests.indexOf(target) : 0;
      for (const item of requests.splice(index, target ? 1 : requests.length)) item.resolve(answer);
      if (index > 0) return;
      if (!requests.length) {
        pending.delete(window);
        contents.removeListener('did-start-navigation', navigate);
        contents.removeListener('render-process-gone', cancel);
        window.removeListener('closed', cancel);
        window.removeListener('hide', cancel);
      }
      if (!contents.isDestroyed()) sendDesktopEvent(contents, 'beings:confirmation-changed');
    };
    pending.set(window, { requests, finish });
    contents.on('did-start-navigation', navigate);
    contents.once('render-process-gone', cancel);
    window.once('closed', cancel);
    window.once('hide', cancel);
    sendDesktopEvent(contents, 'beings:confirmation-changed');
  });
}

export function registerConfirmationIpc(
  handle: RegisterHandler,
  getWindow: () => BrowserWindow | null,
) {
  const current = () => {
    const window = getWindow();
    return window ? pending.get(window) : undefined;
  };
  handle('beings:confirmation-pending', () => current()?.requests[0].prompt ?? null);
  handle('beings:confirmation-answer', (id, answer) => {
    const queue = current();
    if (!queue) return;
    const { prompt } = queue.requests[0];
    if (
      prompt.id !== id ||
      !Number.isInteger(answer?.response) ||
      answer.response < -1 ||
      answer.response >= prompt.buttons.length
    )
      return;
    queue.finish(queue.requests[0], {
      response: answer.response,
      checkboxChecked: Boolean(prompt.checkboxLabel && answer.checkboxChecked === true),
    });
  });
}
