import { t } from '../locales/home';
import { workspacePath, workspaceListing } from '../../shared/files/being';
import { open, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import {
  MAX_HOME_PREVIEW,
  homePreviewTooLarge,
  type HomeFileList,
  type HomeFilePreview,
} from '../../shared/home/api';
import type { HomeClient } from './client';
import type { HomeService } from './service';

export { workspacePath } from '../../shared/files/being';
const contentPath = (file: string) => '/v1/me/files/content?' + new URLSearchParams({ path: file });
interface FileDialogs {
  reveal?(path: string): void;
  chooseDownload(name: string): Promise<string | undefined>;
}
/** Native-selected paths never come from renderer IPC or remote metadata. */
export class HomeFiles {
  private transferring = false;
  constructor(
    private client: HomeClient,
    private home: Pick<HomeService, 'fileAccess'>,
    private dialogs: FileDialogs,
  ) {}
  async list(value: unknown): Promise<HomeFileList> {
    const directory = workspacePath(value, true),
      check = await this.home.fileAccess();
    const result = await this.client.request<HomeFileList>(
      '/v1/me/files' + (directory ? '?' + new URLSearchParams({ path: directory }) : ''),
    );
    check();
    return workspaceListing(result, directory, (key) => t(key));
  }
  async preview(value: unknown, includeOwner = false): Promise<HomeFilePreview> {
    const file = workspacePath(value),
      check = await this.home.fileAccess();
    const bytes = await this.client.request(contentPath(file), {}, async (response, progress) => {
      const reader = response.body?.getReader();
      if (!reader) throw new Error(t('fileUnavailable'));
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          check();
          if (part.done) break;
          progress();
          size += part.value.byteLength;
          if (size > MAX_HOME_PREVIEW) throw new Error(homePreviewTooLarge());
          chunks.push(part.value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      return new Uint8Array(Buffer.concat(chunks));
    });
    const owner = check();
    return { name: file.split('/').pop()!, path: file, bytes, ...(includeOwner && { owner }) };
  }
  private async transfer<T>(operation: () => Promise<T>) {
    if (this.transferring) throw new Error(t('transferBusy'));
    this.transferring = true;
    try {
      return await operation();
    } finally {
      this.transferring = false;
    }
  }
  download(value: unknown, reveal = false, sha256?: unknown, previewSha256?: unknown) {
    if (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)))
      throw new Error(t('downloadMismatch'));
    if (
      previewSha256 !== undefined &&
      (typeof previewSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(previewSha256))
    )
      throw new Error(t('fileUnavailable'));
    const file = workspacePath(value);
    return this.transfer(async () => {
      const check = await this.home.fileAccess();
      // A remote name is only a suggested basename, never a host path.
      const name = file
        .split('/')
        .pop()!
        .replace(/[<>:"|?*]/g, '_');
      const selected = await this.dialogs.chooseDownload(name);
      check();
      if (!selected) return false;
      const temporary = selected + '.' + randomUUID() + '.part';
      try {
        const digest = await this.client.request(
          contentPath(file),
          {},
          async (response, progress) => {
            const reader = response.body?.getReader();
            if (!reader) throw new Error(t('fileUnavailable'));
            try {
              const hash = sha256 || previewSha256 ? createHash('sha256') : undefined;
              const target = await open(temporary, 'wx', 0o600);
              try {
                while (true) {
                  const part = await reader.read();
                  check();
                  if (part.done) break;
                  progress();
                  hash?.update(part.value);
                  await target.writeFile(part.value);
                }
              } finally {
                await target.close();
              }
              return hash?.digest('hex');
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
            }
          },
        );
        check();
        if (sha256 && digest !== sha256.toLowerCase()) throw new Error(t('downloadMismatch'));
        if (previewSha256 && digest !== previewSha256.toLowerCase()) return null;
        await rename(temporary, selected);
        if (reveal) this.dialogs.reveal?.(selected);
        return true;
      } finally {
        await rm(temporary, { force: true });
      }
    });
  }
}
