/** A local reference, never a network URL. Relative paths resolve against the Portal workspace. */
function localPath(value: unknown, decodeURLPath: boolean): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    /[\x00-\x1f\x7f]/.test(value) ||
    /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)
  )
    return;
  let file = value.trim();
  if (/^file:/i.test(file)) {
    try {
      const url = new URL(file);
      if (url.hostname && url.hostname !== 'localhost') return;
      file = decodeURIComponent(url.pathname);
      if (/^\/[a-z]:\//i.test(file)) file = file.slice(1);
    } catch {
      return;
    }
  } else {
    if (/^[a-z][a-z\d+.-]*:/i.test(file) && !/^[a-z]:[\\/]/i.test(file)) return;
    // Markdown URLs can encode spaces and Unicode. Do not decode literal paths twice.
    if (decodeURLPath) {
      try {
        file = decodeURIComponent(file);
      } catch {
        /* A literal percent is a valid filename. */
      }
    }
  }
  file = file.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, '');
  if (!file || /[\x00-\x1f\x7f]/.test(file) || /^(?:\/\/|\\\\)/.test(file)) return;
  if (!/[<>"|?*]/.test(file)) return file;
}

const filename = /(?:^|[\\/])[^\\/]+\.[a-z\d]{1,16}$/i;

export function localFileReference(value: unknown, decodeURLPath = false) {
  const file = localPath(value, decodeURLPath);
  // Require an extension so ordinary inline code is not turned into a link.
  if (file && filename.test(file)) return file;
}

export function isChecksumManifest(file: string) {
  return /(?:^|[\\/])(?:SHA(?:1|224|256|384|512)?|MD5|CHECK)SUMS$/i.test(file);
}

/** Only explicit Work deliveries may also name a checksum manifest without an extension. */
export function deliveryFileReference(value: unknown, decodeURLPath = false) {
  const file = localPath(value, decodeURLPath);
  if (file && (filename.test(file) || isChecksumManifest(file))) return file;
}

export function resolveLocalFilePath(reference: string, directory?: string): string {
  return directory && !/^(?:[\\/]|[a-z]:[\\/]|~\/)/i.test(reference)
    ? `${directory.replace(/[\\/]$/, '')}/${reference}`
    : reference;
}

export const rasterPreviewExtension = /\.(png|jpe?g|webp|gif)$/i;

export const localFileUnavailableReasons = [
  'missing',
  'permission',
  'invalid-path',
  'unsupported',
  'too-large',
  'unavailable',
] as const;
// false is retained for older main/preload versions that only report availability.
export type LocalFileCheckResult = boolean | (typeof localFileUnavailableReasons)[number];

/** Maximum payload of a single local preview read, independent of file size. */
export const localFileChunkSize = 384 * 1024;

export interface LocalFilePreview {
  /** Present when the contents stay with the host instead of being copied over IPC. */
  chunkedSize?: number;
  id: string;
  sha256?: string;
  path: string;
  name: string;
  extension: string;
  text?: string;
  bytes?: Uint8Array;
  mime?: string;
  url?: string;
}

export type LocalFileRevealResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'missing' | 'permission' | 'invalid-path';
    };

export interface LocalFilesAPI {
  checkLocalFiles?(paths: string[]): Promise<LocalFileCheckResult[]>;
  revealLocalFile?(path: string): Promise<LocalFileRevealResult | boolean>;
  /** 'inline' hashes only a small in-memory reply. Verify a large file by ID after delivery lookup. */
  previewLocalFile?(path: string, withHash?: boolean | 'inline'): Promise<LocalFilePreview>;
  hashLocalFilePreview?(id: string): Promise<string>;
  readLocalFileChunk?(id: string, offset: number, length: number): Promise<Uint8Array>;
  releaseLocalFilePreview?(id: string): Promise<void>;
  onLocalPreviewFailed?(callback: (id: string) => void): () => void;
  onLocalPreviewNavigated?(callback: (id: string) => void): () => void;
  downloadDirectory?(change?: boolean): Promise<string | undefined>;
  registerAttachmentSource?(file: File): Promise<string | null>;
}
