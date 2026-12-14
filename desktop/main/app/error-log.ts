import { t } from '../locales/app';
import { appendFile, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { redact } from '../chat/connection';
import { PortalRuntimeError, publicErrorMessage } from '../../shared/errors';
import { Win32FileError } from '../platform/file-operations';

export class ClientErrorLog {
  readonly directory: string;
  readonly file: string;
  readonly runtimeFile: string;
  private writing = Promise.resolve();
  private queue: {
    file: string;
    entry: string;
    maxBytes: number;
    bytes: number;
    sequence: number;
  }[] = [];
  private accepted = 0;
  private completed = 0;
  private waiters: { target: number; resolve: () => void }[] = [];
  private queuedBytes = 0;
  private draining = false;
  private dropped = 0;
  private recent = new Map<string, number>();
  constructor(
    directory: string,
    private secrets: () => string[] = () => [],
  ) {
    this.directory = path.join(directory, 'logs');
    this.file = path.join(this.directory, 'client-errors.log');
    this.runtimeFile = path.join(this.directory, 'client-runtime.log');
  }
  private append(file: string, entry: string, maxBytes: number) {
    const bytes = Buffer.byteLength(entry);
    // Bound both byte storage and per-entry overhead, independently of rotation.
    if (this.queuedBytes + bytes > 1024 * 1024 || this.queue.length >= 2048) {
      this.dropped++;
      return;
    }
    this.queue.push({ file, entry, maxBytes, bytes, sequence: ++this.accepted });
    this.queuedBytes += bytes;
    if (this.draining) return;
    this.draining = true;
    this.writing = this.writing.then(async () => {
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        while (this.queue.length || this.dropped) {
          if (this.dropped) {
            const count = this.dropped;
            this.dropped = 0;
            await this.writeBatch(
              this.file,
              t('logOverflow', { value: new Date().toISOString(), count }),
              1024 * 1024,
            );
          }
          const first = this.queue.shift();
          if (!first) continue;
          this.queuedBytes -= first.bytes;
          let entry = first.entry,
            bytes = first.bytes,
            sequence = first.sequence;
          while (this.queue[0]?.file === first.file && bytes + this.queue[0].bytes <= 128_000) {
            const next = this.queue.shift()!;
            this.queuedBytes -= next.bytes;
            bytes += next.bytes;
            entry += next.entry;
            sequence = next.sequence;
          }
          await this.writeBatch(first.file, entry, first.maxBytes);
          this.complete(sequence);
        }
      } catch (error) {
        this.queue = [];
        this.queuedBytes = 0;
        this.dropped = 0;
        this.complete(this.accepted);
        console.error('Client log unavailable:', redact(String(error), this.secrets()));
      } finally {
        this.draining = false;
      }
    });
  }
  private complete(sequence: number) {
    this.completed = sequence;
    const ready = this.waiters.filter((waiter) => waiter.target <= sequence);
    this.waiters = this.waiters.filter((waiter) => waiter.target > sequence);
    for (const waiter of ready) waiter.resolve();
  }
  private async writeBatch(file: string, entry: string, maxBytes: number) {
    const size = await stat(file).then(
      (info) => info.size,
      (error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
        throw error;
      },
    );
    if (size + Buffer.byteLength(entry) > maxBytes) {
      await rm(file + '.previous', { force: true });
      if (size) await rename(file, file + '.previous');
    }
    await appendFile(file, entry, { mode: 0o600 });
  }
  info(context: string, detail: unknown) {
    const text = redact(String(detail), this.secrets()).slice(0, 32_000);
    this.append(
      this.runtimeFile,
      `${new Date().toISOString()} [${context}]\n${text}\n\n`,
      10 * 1024 * 1024,
    );
  }
  report(
    context: string,
    error: unknown,
    fallback?: string,
    fields?: Record<string, unknown>,
  ): string {
    const message = publicErrorMessage(error, fallback);
    const secrets = this.secrets();
    const lines = [fields && JSON.stringify(fields), message].filter(Boolean);
    const stacks: string[] = [];
    const seen = new Set<Error>();
    const appendError = (value: unknown) => {
      if (!(value instanceof Error)) {
        lines.push(String(value));
        return;
      }
      if (seen.has(value)) return;
      seen.add(value);
      const { code, errno, syscall, path, dest, exitCode } = value as NodeJS.ErrnoException & {
        dest?: string;
        exitCode?: number;
      };
      const native = JSON.stringify({
        reason: value instanceof PortalRuntimeError ? value.reason : undefined,
        code,
        errno,
        syscall,
        path,
        dest,
        exitCode,
        ...(value instanceof Win32FileError ? value.failure : {}),
      });
      if (native !== '{}') lines.push(native);
      // Keep native fields and nested causes ahead of verbose command output and stacks.
      lines.push(redact(value.message, secrets).slice(0, 1500));
      if (value.stack) stacks.push(value.stack);
      if (value.cause !== undefined) appendError(value.cause);
      if (value instanceof AggregateError) value.errors.forEach(appendError);
    };
    appendError(error);
    const detail = redact([...lines, ...stacks].join('\n'), secrets).slice(0, 32_000);
    const key = context + '\n' + detail;
    const now = Date.now();
    if (now - (this.recent.get(key) || 0) > 15_000) {
      if (this.recent.size >= 100) this.recent.delete(this.recent.keys().next().value!);
      this.recent.set(key, now);
      const entry = `${new Date(now).toISOString()} [${context}]\n${detail}\n\n`;
      this.append(this.file, entry, 1024 * 1024);
    }
    return message;
  }
  async flush() {
    // Wait only for records already accepted, so ongoing telemetry cannot hold
    // a log export or application shutdown hostage to future producers.
    const target = this.accepted;
    if (this.completed >= target) return;
    await new Promise<void>((resolve) => this.waiters.push({ target, resolve }));
  }
  async exportSnapshot(runtime: string[], status: Record<string, unknown>) {
    await this.flush();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFile(this.file, t('noClientErrorsYetFutureErrors'), {
      flag: 'wx',
      mode: 0o600,
    }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    await writeFile(
      path.join(this.directory, 'portal-runtime.log'),
      redact(runtime.join('\n') || t('noPortalOutputYetSeePortal'), this.secrets()),
      { mode: 0o600 },
    );
    await writeFile(
      path.join(this.directory, 'portal-status.json'),
      redact(JSON.stringify(status, null, 2), this.secrets()),
      { mode: 0o600 },
    );
  }
  async recentText() {
    await this.flush();
    let file;
    try {
      file = await open(this.file, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
    try {
      const { size } = await file.stat();
      const start = Math.max(0, size - 16_000);
      const buffer = Buffer.alloc(Math.min(size, 16_000));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      return start ? t('earlierContentOmitted') + text.slice(text.indexOf('\n') + 1) : text;
    } finally {
      await file.close();
    }
  }
}
