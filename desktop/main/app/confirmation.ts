import type { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import type { ConfirmationAnswer, ConfirmationPrompt } from '../../shared/confirmation';
import type { RegisterHandler } from './ipc';

interface PendingConfirmation {
  prompt: ConfirmationPrompt;
  finish: (answer: ConfirmationAnswer) => void;
}

const pending = new WeakMap<BrowserWindow, Map<string, PendingConfirmation>>();

export function showConfirmation(window: BrowserWindow, prompt: ConfirmationPrompt): Promise<ConfirmationAnswer> {
  const cancelled = { response: -1, checkboxChecked: false };
  if (window.isDestroyed() || window.webContents.isDestroyed()) return Promise.resolve(cancelled);
  const contents = window.webContents;
  const requests = pending.get(window) ?? new Map<string, PendingConfirmation>();
  pending.set(window, requests);
  const id = randomUUID();
  return new Promise(resolve => {
    const cancel = () => finish(cancelled);
    const navigate = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (event.isMainFrame && !event.isSameDocument) cancel();
    };
    const finish = (answer: ConfirmationAnswer) => {
      if (!requests.delete(id)) return;
      contents.removeListener('did-start-navigation', navigate);
      contents.removeListener('render-process-gone', cancel);
      window.removeListener('closed', cancel);
      window.removeListener('hide', cancel);
      resolve(answer);
      if (!contents.isDestroyed()) contents.send('beings:confirmation-changed');
    };
    requests.set(id, { prompt, finish });
    contents.on('did-start-navigation', navigate);
    contents.once('render-process-gone', cancel);
    window.once('closed', cancel);
    window.once('hide', cancel);
    contents.send('beings:confirmation-changed');
  });
}

export function registerConfirmationIpc(handle: RegisterHandler, getWindow: () => BrowserWindow | null) {
  const requests = () => {
    const window = getWindow();
    return window ? pending.get(window) : undefined;
  };
  handle('beings:confirmation-pending', () => {
    const first = requests()?.entries().next().value;
    return first ? { id: first[0], ...first[1].prompt } : null;
  });
  handle('beings:confirmation-answer', (id: string, answer: ConfirmationAnswer) => {
    const first = requests()?.entries().next().value;
    if (!first || first[0] !== id || !answer || !Number.isInteger(answer.response) ||
        answer.response < -1 || answer.response >= first[1].prompt.buttons.length) return;
    first[1].finish({
      response: answer.response,
      checkboxChecked: Boolean(first[1].prompt.checkboxLabel && answer.checkboxChecked === true),
    });
  });
}
