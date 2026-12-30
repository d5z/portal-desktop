import { t } from '../locales/app';
import type { WebContents } from 'electron';
import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { LocalPreviewSource } from './local-preview-source';
import { sendDesktopEvent } from './events';
import { htmlPreviewPolicy, previewLinkScript } from './html-preview';
import {
  localDirectoryReference,
  previewFileReference,
  localFileChunkSize,
  type LocalFilePreview,
  type LocalFileRevealResult,
  type LocalFileCheckResult,
} from '../../shared/files/local';
import {
  detectTextEncoding,
  mayPreviewAsText,
  textPreviewProbeSize,
} from '../../shared/files/text-preview';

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
const htmlPrefix = Buffer.from('<!doctype html><meta charset="utf-8">' + previewLinkScript);

type PreviewOwner = { contents: WebContents };
type PreviewDocument = {
  source: LocalPreviewSource;
  type?: string;
  owner?: PreviewOwner;
  lifetime: AbortController;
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
        if (document.owner === owner) this.close(id, document);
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

  private close(id: string, document: PreviewDocument) {
    this.documents.delete(id);
    document.lifetime.abort();
    void document.source.close();
  }

  release(id: unknown, contents?: WebContents) {
    if (typeof id !== 'string') return;
    const document = this.documents.get(id);
    if (document && document.owner?.contents === contents) this.close(id, document);
  }

  private failed(id: string, document: PreviewDocument) {
    if (this.documents.get(id) !== document) return;
    this.close(id, document);
    sendDesktopEvent(document.owner?.contents, 'beings:local-preview-failed', id);
  }

  private chunked(id: unknown, contents?: WebContents) {
    if (typeof id !== 'string') throw new Error(t('invalidFileCheckRequest'));
    const document = this.documents.get(id);
    if (!document || document.owner?.contents !== contents || document.source.bytes)
      throw new DOMException('Preview closed', 'AbortError');
    return { id, document };
  }

  async digest(id: unknown, contents?: WebContents) {
    return this.chunked(id, contents).document.source.digest();
  }

  async chunk(reference: unknown, offset: unknown, length: unknown, contents?: WebContents) {
    const { id, document } = this.chunked(reference, contents);
    if (
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > document.source.size ||
      typeof length !== 'number' ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > localFileChunkSize
    )
      throw new Error(t('invalidFileCheckRequest'));
    try {
      return new Uint8Array(await document.source.read(offset, length));
    } catch (error) {
      this.failed(id, document);
      throw error;
    }
  }

  private async resolvePath(reference: unknown, kind: 'file' | 'directory' = 'file') {
    const input =
      kind === 'directory' ? localDirectoryReference(reference) : previewFileReference(reference);
    // A foreign absolute path must never resolve to a namesake in the workspace.
    if (
      !input ||
      (process.platform === 'win32' ? input.startsWith('/') : /^[a-z]:[\\/]/i.test(input))
    )
      throw Object.assign(new Error(t('invalidLocalPath')), { code: 'INVALID_PATH' });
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
    if (kind === 'directory' ? !info.isDirectory() : !info.isFile())
      throw Object.assign(
        new Error(t(kind === 'directory' ? 'invalidLocalPath' : 'selectAFileFoldersCannotBe')),
        { code: 'INVALID_PATH' },
      );
    return { file, info };
  }

  async reveal(
    reference: unknown,
    showItem: (file: string) => void | Promise<void>,
    kind: 'file' | 'directory' = 'file',
  ): Promise<LocalFileRevealResult> {
    let file: string;
    try {
      ({ file } = await this.resolvePath(reference, kind));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, reason: 'missing' };
      if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'permission' };
      if (code === 'INVALID_PATH') return { ok: false, reason: 'invalid-path' };
      throw error;
    }
    // Revealing a file requires no content read or preview support.
    await showItem(file);
    return { ok: true };
  }

  private async resolvePreviewFile(reference: unknown) {
    const { file } = await this.resolvePath(reference);
    const extension = path.extname(file).slice(1).toLowerCase() || 'txt';
    const mime = Object.hasOwn(binaryTypes, extension) ? binaryTypes[extension] : undefined;
    if (!mime && !mayPreviewAsText(file))
      throw Object.assign(new Error(t('theClientCantPreviewThisFile')), { code: 'UNSUPPORTED' });
    await access(file, constants.R_OK);
    return { file, extension, mime };
  }

  async available(references: unknown): Promise<LocalFileCheckResult[]> {
    if (!Array.isArray(references) || references.length > 64)
      throw new Error(t('invalidFileCheckRequest'));
    // Only metadata is read: checking links does not read or execute file contents.
    return Promise.all(
      references.map((reference) =>
        this.resolvePreviewFile(reference).then(
          (): LocalFileCheckResult => true,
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
              default:
                return 'unavailable';
            }
          },
        ),
      ),
    );
  }

  // IPC drops custom Error fields. Preserve the unsupported result of the content
  // probe so the viewer can show the same message as a failed metadata check.
  async previewForWindow(reference: unknown, withHash: unknown, contents: WebContents) {
    try {
      return await this.preview(
        reference,
        withHash === 'inline' ? 'inline' : withHash === true,
        contents,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'UNSUPPORTED') return 'unsupported' as const;
      throw error;
    }
  }

  async preview(
    reference: unknown,
    withHash: boolean | 'inline' = false,
    contents?: WebContents,
  ): Promise<LocalFilePreview> {
    const owner = this.page(contents);
    const { file, extension, mime } = await this.resolvePreviewFile(reference);
    const source = await LocalPreviewSource.open(file);
    const html = extension === 'html' || extension === 'htm';
    const result: LocalFilePreview = {
      id: randomUUID(),
      path: file,
      name: path.basename(file),
      extension,
    };
    let retained = false;
    try {
      if (html) {
        // Keep the original bytes for the sandbox, including non-UTF-8 documents.
        result.text = source.bytes?.toString('utf8');
      } else if (mime) {
        result.mime = mime;
        if (source.bytes) result.bytes = new Uint8Array(source.bytes);
      } else {
        // Probe the same file handle used for page reads, only after an explicit open.
        const prefix = source.bytes ?? (await source.read(0, textPreviewProbeSize));
        const encoding = detectTextEncoding(prefix, source.size);
        if (!encoding)
          throw Object.assign(new Error(t('theClientCantPreviewThisFile')), {
            code: 'UNSUPPORTED',
          });
        if (source.bytes) result.text = new TextDecoder(encoding).decode(source.bytes);
        else result.encoding = encoding;
      }
      if (!source.bytes) result.chunkedSize = source.size;
      if (html || !source.bytes) {
        if (contents && this.pages.get(contents) !== owner)
          throw new DOMException('Preview closed', 'AbortError');
        if (this.documents.size >= 32) {
          const oldest = [...this.documents].find(([, document]) => document.owner === owner);
          if (!oldest) throw new Error(t('previewCapacityExceeded'));
          this.close(...oldest);
        }
        const resource = html ? 'text/html' : mime?.startsWith('image/') ? mime : undefined;
        this.documents.set(result.id, {
          source,
          type: resource,
          owner,
          lifetime: new AbortController(),
        });
        retained = true;
        if (resource)
          result.url = `beings://preview/${result.id}/${encodeURIComponent(result.name)}`;
      }
      if (withHash === true || (withHash === 'inline' && source.bytes))
        result.sha256 = await source.digest();
      return result;
    } catch (error) {
      if (retained) this.release(result.id, contents);
      else await source.close();
      throw error;
    }
  }

  async resource(request: Request): Promise<Response> {
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    const url = new URL(request.url);
    const [, id, ...segments] = url.pathname.split('/');
    const document = this.documents.get(id);
    if (!document?.type) return new Response('Preview closed', { status: 404 });
    let otherDocument = /\.html?$/i.test(url.pathname);
    let source = document.source;
    const dispose = () => {
      if (source !== document.source) void source.close();
    };
    try {
      const relative = decodeURIComponent(segments.join('/'));
      if (relative.includes('\\') || relative.includes('\0'))
        return new Response('Forbidden', { status: 403 });
      let type = document.type;
      if (relative !== path.basename(source.file)) {
        if (type !== 'text/html') return new Response('Forbidden', { status: 403 });
        const root = path.dirname(source.file);
        const file = await realpath(path.resolve(root, relative));
        if (!file.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
        const extension = path.extname(file).slice(1).toLowerCase();
        if (!Object.hasOwn(resourceTypes, extension))
          return new Response('Unsupported resource', { status: 403 });
        type = resourceTypes[extension];
        source = await LocalPreviewSource.open(file, document.source);
      }
      otherDocument = source !== document.source && (otherDocument || type === 'text/html');
      const signal = AbortSignal.any([request.signal, document.lifetime.signal]);
      signal.throwIfAborted();
      const prefix = type === 'text/html' ? htmlPrefix : undefined;
      let offset = 0;
      const headers = {
        'Content-Type': type,
        'Content-Length': String(source.size + (prefix?.length ?? 0)),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': htmlPreviewPolicy(`beings://preview/${id}/`),
      };
      let cancelled = false;
      const finish = () => {
        signal.removeEventListener('abort', dispose);
        dispose();
      };
      signal.addEventListener('abort', dispose, { once: true });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (prefix) controller.enqueue(prefix);
        },
        pull: async (controller) => {
          try {
            signal.throwIfAborted();
            if (offset < source.size) {
              const bytes = await source.read(offset, localFileChunkSize);
              signal.throwIfAborted();
              if (cancelled) return;
              controller.enqueue(bytes);
              offset += bytes.length;
            }
            if (offset === source.size) {
              controller.close();
              finish();
            }
          } catch (error) {
            finish();
            if (!cancelled && !signal.aborted && source === document.source)
              this.failed(id, document);
            throw error;
          }
        },
        cancel() {
          cancelled = true;
          finish();
        },
      });
      return new Response(body, { headers });
    } catch {
      dispose();
      return new Response('File unavailable', { status: 404 });
    } finally {
      // Only revoke. A resource fetch cannot prove which page is visible, and
      // the sandboxed HTML must never be allowed to assert a successful match.
      if (otherDocument && this.documents.get(id) === document)
        sendDesktopEvent(document.owner?.contents, 'beings:local-preview-navigated', id);
    }
  }
}
