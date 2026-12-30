/** A local reference, never a network URL. Relative paths resolve against the Portal workspace. */
export function localFileReference(value: unknown, decodeURLPath = false): string | undefined {
  const file = localPath(value, decodeURLPath);
  // Require a filename extension so ordinary inline code is not turned into a link.
  return file && /(?:^|[\\/])[^\\/]+\.[a-z\d]{1,16}$/i.test(file) ? file : undefined;
}

export function localDirectoryReference(value: unknown, decodeURLPath = false) {
  const directory = localPath(value, decodeURLPath);
  if (!directory || !/[\\/]$/.test(directory) || /^[\\/]{2}/.test(directory)) return;
  return directory;
}

function localPath(value: unknown, decodeURLPath: boolean) {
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
  if (/[<>"|?*]/.test(file)) return;
  return file;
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
export type LocalFileCheckResult =
  | boolean
  | (typeof localFileUnavailableReasons)[number]
  | { reason: 'too-large'; sizeBytes: number; limitBytes: number };

export interface LocalFilePreview {
  id: string;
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
  openLocalDirectory?(path: string): Promise<LocalFileRevealResult>;
  copyLocalFilePath?(path: string): Promise<LocalFileRevealResult>;
  revealLocalFile?(path: string): Promise<LocalFileRevealResult | boolean>;
  previewLocalFile?(path: string): Promise<LocalFilePreview>;
  releaseLocalFilePreview?(id: string): Promise<void>;
  downloadDirectory?(change?: boolean): Promise<string | undefined>;
  attachmentFolderName?(file: File): string | undefined;
  registerAttachmentSource?(file: File): Promise<string | null>;
}
