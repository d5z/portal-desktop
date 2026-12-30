import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { localFileChunkSize } from '../../shared/files/local';
import { t } from '../locales/app';

/** Retain the open file, so a path replacement cannot redirect a later page read. */
export class LocalPreviewSource {
  private constructor(
    readonly file: string,
    readonly identity: string | undefined,
    readonly size: number,
    private readonly version: bigint,
    private handle: FileHandle | undefined,
    readonly bytes?: Buffer,
  ) {}

  static async open(file: string, pinned?: LocalPreviewSource) {
    if (file === pinned?.file) return pinned;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let retained = false;
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile()) throw new Error(t('selectAFileFoldersCannotBe'));
      const identity = info.ino ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : undefined;
      if (identity && identity === pinned?.identity) return pinned;
      const size = Number(info.size);
      const source = new LocalPreviewSource(file, identity, size, info.mtimeNs, handle);
      if (size <= localFileChunkSize) {
        const bytes = await source.read(0, size);
        return new LocalPreviewSource(file, identity, size, info.mtimeNs, undefined, bytes);
      }
      retained = true;
      return source;
    } finally {
      if (!retained) await handle.close();
    }
  }

  async read(offset: number, length: number): Promise<Buffer> {
    if (this.bytes) return this.bytes.subarray(offset, offset + length);
    const handle = this.handle;
    if (!handle) throw new DOMException('Preview closed', 'AbortError');
    const buffer = Buffer.allocUnsafeSlow(Math.min(length, this.size - offset));
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        buffer.length - filled,
        offset + filled,
      );
      if (!bytesRead) throw new Error(t('thisFileIsBeingWrittenRefresh'));
      filled += bytesRead;
    }
    const info = await handle.stat({ bigint: true });
    if (Number(info.size) !== this.size || info.mtimeNs !== this.version)
      throw new Error(t('thisFileIsBeingWrittenRefresh'));
    if (!this.handle) throw new DOMException('Preview closed', 'AbortError');
    return buffer;
  }

  async digest() {
    const hash = createHash('sha256');
    for (let offset = 0; offset < this.size; offset += localFileChunkSize)
      hash.update(await this.read(offset, localFileChunkSize));
    return hash.digest('hex');
  }

  close() {
    const handle = this.handle;
    this.handle = undefined;
    return handle?.close();
  }
}
