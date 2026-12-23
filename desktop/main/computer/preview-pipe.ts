import type { Duplex } from 'node:stream';
import {
  nativePreviewFailures,
  type ComputerPointer,
  type ComputerPreviewFailure,
} from '../../shared/host/portal';

// The action session and ScreenCaptureKit share a Portal process. Only this
// pipe carries live frames, never the stdout stream consumed by the model.
export class PreviewPipe {
  private sequence = 0;
  private active?: {
    id: number;
    frame(jpeg: string): void;
    ended(userStopped?: boolean, reason?: ComputerPreviewFailure): void;
    pointer?(value: ComputerPointer): void;
    paused?(): void;
  };

  constructor(private readonly pipe: Duplex) {
    let buffer = '';
    pipe.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      let boundary: number;
      // 135,000 JPEG bytes plus the JSON envelope. Preserve partial lines
      // across a target change so late frames never reach a new subscriber.
      while ((boundary = buffer.indexOf('\n')) !== -1) {
        if (boundary > 180_064 || !this.receive(buffer.slice(0, boundary))) return pipe.destroy();
        buffer = buffer.slice(boundary + 1);
      }
      if (buffer.length > 180_064) pipe.destroy();
    });
    pipe.once('error', () => pipe.destroy());
    pipe.once('close', () => this.end(false, 'transport'));
  }

  private receive(line: string) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return false;
    }
    if (!Number.isSafeInteger(message?.id)) return false;
    const current = this.active;
    if (!current || current.id !== message.id) return true;
    // Each native message carries at most one payload. Never forward native
    // error text or accept a peer-supplied transport failure.
    const fields = Object.keys(message).length;
    if (fields === 1) this.end();
    else if (fields !== 2) return false;
    else if (message.paused === true) current.paused?.();
    else if (message.userStopped === true) this.end(true);
    else if (nativePreviewFailures.includes(message.reason)) this.end(false, message.reason);
    else if (message.pointer !== undefined) {
      const pointer = message.pointer;
      if (
        !pointer ||
        !Number.isSafeInteger(pointer.seq) ||
        pointer.seq <= 0 ||
        !Number.isFinite(pointer.x) ||
        pointer.x < 0 ||
        pointer.x > 1 ||
        !Number.isFinite(pointer.y) ||
        pointer.y < 0 ||
        pointer.y > 1 ||
        !['move', 'click', 'drag', 'scroll', 'input'].includes(pointer.kind)
      )
        return false;
      const { x, y, kind, seq } = pointer;
      current.pointer?.({ x, y, kind, seq });
    } else if (
      typeof message.data === 'string' &&
      message.data.length <= 180_000 &&
      /^\/9j\/[A-Za-z\d+/]+=*$/.test(message.data)
    )
      current.frame(message.data);
    else return false;
    return true;
  }

  private end(userStopped = false, reason?: ComputerPreviewFailure) {
    const current = this.active;
    this.active = undefined;
    if (reason) current?.ended(false, reason);
    else current?.ended(userStopped);
  }

  watch(
    pid: number,
    windowId: number,
    frame: (jpeg: string) => void,
    ended: (userStopped?: boolean, reason?: ComputerPreviewFailure) => void,
    pointer?: (value: ComputerPointer) => void,
    paused?: () => void,
  ) {
    if (!this.pipe.writable) {
      ended(false, 'transport');
      return;
    }
    const id = ++this.sequence;
    this.active = { id, frame, ended, pointer, paused };
    this.pipe.write(JSON.stringify({ id, pid, windowId }) + '\n');
    return {
      reveal: () => {
        if (this.active?.id === id && this.pipe.writable)
          this.pipe.write(JSON.stringify({ id, reveal: true }) + '\n');
      },
      stop: () => {
        if (this.active?.id !== id) return;
        this.active = undefined;
        if (this.pipe.writable) this.pipe.write(JSON.stringify({ id }) + '\n');
      },
    };
  }
}
