import { t } from '../locales/app';
import type { WebContents } from 'electron';
import { access, open, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { sendDesktopEvent } from './events';
import { htmlPreviewPolicy, previewLinkScript } from './html-preview';
import {
  deliveryFileReference,
  isChecksumManifest,
  type LocalFilePreview,
  type LocalFileRevealResult,
  type LocalFileCheckResult,
} from '../../shared/files/local';

const textTypes = new Set([
  'html',
  'htm',
  'txt',
  'md',
  'markdown',
  'csv',
  'json',
  'js',
  'jsx',
  'ts',
  'tsx',
  'css',
  'py',
  'rs',
  'yaml',
  'yml',
  'xml',
  'log',
  'sh',
  'sql',
]);
const binaryTypes: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  zip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};
const resourceTypes: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
};
async function readBounded(file: string, limit: number, pinned?: PreviewDocument) {
  // A save by atomic rename still names the pinned document. A hard link can
  // also name the original inode after the directory entry has been replaced.
  if (pinned && file === pinned.file) return pinned;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error(t('selectAFileFoldersCannotBe'));
    const identity = stat.ino ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : undefined;
    if (identity && pinned?.identity === identity) return pinned;
    if (stat.size > limit)
      throw new Error(t('fileTooLargeThePreviewLimit', { value: limit / 1024 / 1024 }));
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > stat.size) throw new Error(t('thisFileIsBeingWrittenRefresh'));
    return { bytes: bytes.subarray(0, offset), identity };
  } finally {
    await handle.close();
  }
}

type PreviewOwner = { contents: WebContents };
type PreviewDocument = {
  file: string;
  identity?: string;
  bytes: Buffer;
  owner?: PreviewOwner;
};

/** Only the trusted shell creates/revokes capabilities. HTML receives no filesystem or IPC access. */
export class LocalFilePreviews {
  private documents = new Map<string, PreviewDocument>();
  private pages = new WeakMap<WebContents, PreviewOwner>();
  constructor(private workspace: () => string) {}

  private page(contents?: WebContents) {
    if (!contents) return;
    const current = this.pages.get(contents);
    if (current) return current;
    let owner = { contents };
    this.pages.set(contents, owner);
    const retire = () => {
      for (const [id, document] of this.documents) {
        if (document.owner === owner) this.documents.delete(id);
      }
      owner = { contents };
      this.pages.set(contents, owner);
    };
    // A reload reuses WebContents. Only a committed main document navigation
    // replaces the owner, not iframe navigation or a same-document history update.
    contents.on('did-navigate', retire);
    contents.on('render-process-gone', retire);
    contents.once('destroyed', retire);
    return owner;
  }

  release(id: unknown, contents?: WebContents) {
    if (typeof id === 'string' && this.documents.get(id)?.owner?.contents === contents)
      this.documents.delete(id);
  }

  private async resolveFile(reference: unknown) {
    const input = deliveryFileReference(reference);
    if (!input) throw Object.assign(new Error(t('invalidLocalPath')), { code: 'INVALID_PATH' });
    const expanded = input.startsWith('~/') ? path.join(os.homedir(), input.slice(2)) : input;
    if (!path.isAbsolute(expanded) && !this.workspace())
      throw Object.assign(new Error(t('chooseAWorkingDirectoryInSettings')), {
        code: 'INVALID_PATH',
      });
    let file: string;
    try {
      file = await realpath(path.resolve(this.workspace(), expanded));
    } catch (error) {
      throw Object.assign(new Error(t('fileMissingOrUnreadableCheckThat')), {
        code: (error as NodeJS.ErrnoException).code,
      });
    }
    const info = await stat(file);
    if (!info.isFile())
      throw Object.assign(new Error(t('selectAFileFoldersCannotBe')), { code: 'INVALID_PATH' });
    return { file, info };
  }

  async reveal(
    reference: unknown,
    showItem: (file: string) => void,
  ): Promise<LocalFileRevealResult> {
    let file: string;
    try {
      ({ file } = await this.resolveFile(reference));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, reason: 'missing' };
      if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'permission' };
      if (code === 'INVALID_PATH') return { ok: false, reason: 'invalid-path' };
      throw error;
    }
    // Revealing a file does not read it and is independent of preview type/size limits.
    showItem(file);
    return { ok: true };
  }

  async resolvePreviewFile(reference: unknown): Promise<{ file: string; extension: string }> {
    const { file, info } = await this.resolveFile(reference);
    const extension = isChecksumManifest(file) ? 'txt' : path.extname(file).slice(1).toLowerCase();
    if (!textTypes.has(extension) && !binaryTypes[extension])
      throw Object.assign(new Error(t('theClientCantPreviewThisFile')), { code: 'UNSUPPORTED' });
    if (info.size > (textTypes.has(extension) ? 2 : 128) * 1024 * 1024)
      throw Object.assign(new Error(t('thisFileExceedsThePreviewSize')), { code: 'TOO_LARGE' });
    await access(file, constants.R_OK);
    return { file, extension };
  }

  async available(references: unknown): Promise<LocalFileCheckResult[]> {
    if (!Array.isArray(references) || references.length > 64)
      throw new Error(t('invalidFileCheckRequest'));
    // Only metadata is read: checking links does not read or execute file contents.
    return Promise.all(
      references.map((reference) =>
        this.resolvePreviewFile(reference).then(
          () => true,
          (error): LocalFileCheckResult => {
            switch ((error as NodeJS.ErrnoException).code) {
              case 'ENOENT':
              case 'ENOTDIR':
                return 'missing';
              case 'EACCES':
              case 'EPERM':
                return 'permission';
              case 'INVALID_PATH':
                return 'invalid-path';
              case 'UNSUPPORTED':
                return 'unsupported';
              case 'TOO_LARGE':
                return 'too-large';
              default:
                return 'unavailable';
            }
          },
        ),
      ),
    );
  }

  async preview(
    reference: unknown,
    withHash = false,
    contents?: WebContents,
  ): Promise<LocalFilePreview> {
    const owner = this.page(contents);
    const { file, extension } = await this.resolvePreviewFile(reference);
    const { bytes, identity } = await readBounded(
      file,
      (textTypes.has(extension) ? 2 : 128) * 1024 * 1024,
    );
    const result: LocalFilePreview = {
      id: randomUUID(),
      path: file,
      name: path.basename(file),
      extension,
    };
    if (withHash) result.sha256 = createHash('sha256').update(bytes).digest('hex');
    if (textTypes.has(extension)) result.text = bytes.toString('utf8');
    else {
      result.bytes = new Uint8Array(bytes);
      result.mime = binaryTypes[extension];
    }
    if (['html', 'htm'].includes(extension)) {
      // Pin the bytes used for the source view and digest until refresh or release.
      if (contents && this.pages.get(contents) !== owner)
        throw new DOMException('Preview closed', 'AbortError');
      if (this.documents.size >= 32) {
        const oldest = [...this.documents].find(([, document]) => document.owner === owner);
        if (!oldest) throw new Error(t('previewCapacityExceeded'));
        this.documents.delete(oldest[0]);
      }
      this.documents.set(result.id, { file, identity, bytes, owner });
      result.url = `beings://preview/${result.id}/${encodeURIComponent(result.name)}`;
    }
    return result;
  }

  async resource(request: Request): Promise<Response> {
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    const url = new URL(request.url);
    const [, id, ...segments] = url.pathname.split('/');
    const document = this.documents.get(id);
    if (!document) return new Response('Preview closed', { status: 404 });
    let otherDocument = /\.html?$/i.test(url.pathname);
    try {
      const relative = decodeURIComponent(segments.join('/'));
      if (relative.includes('\\') || relative.includes('\0'))
        return new Response('Forbidden', { status: 403 });
      let type = 'text/html';
      let bytes = document.bytes;
      if (relative !== path.basename(document.file)) {
        const root = path.dirname(document.file);
        const file = await realpath(path.resolve(root, relative));
        if (!file.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
        type = resourceTypes[path.extname(file).slice(1).toLowerCase()];
        if (!type) return new Response('Unsupported resource', { status: 403 });
        ({ bytes } = await readBounded(file, 20 * 1024 * 1024, document));
        if (this.documents.get(id) !== document)
          return new Response('Preview closed', { status: 404 });
      }
      otherDocument = bytes !== document.bytes && (otherDocument || type === 'text/html');
      const scope = `beings://preview/${id}/`;
      return new Response(
        type === 'text/html'
          ? Buffer.concat([
              Buffer.from('<!doctype html><meta charset="utf-8">' + previewLinkScript),
              bytes,
            ])
          : new Uint8Array(bytes),
        {
          headers: {
            'Content-Type': type,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': htmlPreviewPolicy(scope),
          },
        },
      );
    } catch {
      return new Response('File unavailable', { status: 404 });
    } finally {
      // Only revoke. A resource fetch cannot prove which page is visible, and
      // the sandboxed HTML must never be allowed to assert a successful match.
      if (otherDocument && this.documents.get(id) === document)
        sendDesktopEvent(document.owner?.contents, 'beings:local-preview-navigated', id);
    }
  }
}
