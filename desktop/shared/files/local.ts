import type { TextPreviewEncoding } from './text-preview';

/** A local reference, never a network URL. Relative paths resolve against the Portal workspace. */
export function localDirectoryReference(value: unknown, decodeURLPath = false) {
  const directory = localPath(value, decodeURLPath);
  if (!directory || !/[\\/]$/.test(directory) || /^[\\/]{2}/.test(directory)) return;
  return directory;
}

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
  } else if (decodeURLPath) {
    // Markdown URLs can encode spaces and Unicode. Do not decode literal paths twice.
    try {
      file = decodeURIComponent(file);
    } catch {
      /* A literal percent is a valid filename. */
    }
  }
  // An encoded scheme or network share must not become a local path after decoding.
  if (/^\s*[a-z][a-z\d+.-]*:/i.test(file) && !/^[a-z]:[\\/](?![\\/])/i.test(file)) return;
  file = file.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, '');
  if (!file || /[\x00-\x1f\x7f]/.test(file) || /^\s*[\\/]{2}/.test(file)) return;
  if (!/[<>"|?*]/.test(file)) return file;
}

// A path supplied directly to the previewer need not have an extension. The host
// checks that it resolves to a readable file before deciding how to display it.
export function previewFileReference(value: unknown, decodeURLPath = false) {
  const file = localPath(value, decodeURLPath);
  if (file && !file.startsWith('#') && !/(?:^|[\\/])(?:\.{0,2}|~)$/.test(file)) return file;
}

// Avoid turning ordinary inline code, shell commands or branch names into links.
// Explicit Markdown links and Work files already have a target and skip this guess.
export function looksLikeLocalFile(file: string) {
  if (/^(?:[\\/]|[a-z]:[\\/]|~\/|\.\.?[\\/])/i.test(file)) return true;
  const name = file.split(/[\\/]/).at(-1)!;
  return (
    /\.[\p{L}\p{N}][\p{L}\p{N}_+-]*$/u.test(name) ||
    /^(?:readme|licen[sc]e(?:-[\w.-]+)?|changelog|(?:gnu|bsd)?makefile|dockerfile|containerfile|justfile|gemfile|rakefile|pipfile|procfile|vagrantfile|brewfile|podfile|jenkinsfile)$/i.test(
      name,
    ) ||
    /^(?:AUTHORS|BUILD|CHANGES|CODEOWNERS|CONTRIBUTING|COPYING|INSTALL|NEWS|NOTICE|PATENTS|TODO|VERSION|WORKSPACE)$/.test(
      name,
    )
  );
}

export function localFileReference(value: unknown, decodeURLPath = false) {
  const file = previewFileReference(value, decodeURLPath);
  if (file && !isChecksumManifest(file) && looksLikeLocalFile(file)) return file;
}

export function isChecksumManifest(file: string) {
  return /(?:^|[\\/])(?:SHA(?:1|224|256|384|512)?|MD5|CHECK)SUMS$/i.test(file);
}

/** Keep delivery detection and archiving stricter than read-only previews. */
export function deliveryFileReference(value: unknown, decodeURLPath = false) {
  const file = localPath(value, decodeURLPath);
  if (file && (/(?:^|[\\/])[^\\/]+\.[a-z\d]{1,16}$/i.test(file) || isChecksumManifest(file)))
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
  encoding?: TextPreviewEncoding;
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
  /** 'inline' hashes only a small reply. A content probe can reject an otherwise readable file. */
  previewLocalFile?(
    path: string,
    withHash?: boolean | 'inline',
  ): Promise<LocalFilePreview | 'unsupported'>;
  hashLocalFilePreview?(id: string): Promise<string>;
  readLocalFileChunk?(id: string, offset: number, length: number): Promise<Uint8Array>;
  releaseLocalFilePreview?(id: string): Promise<void>;
  onLocalPreviewFailed?(callback: (id: string) => void): () => void;
  onLocalPreviewNavigated?(callback: (id: string) => void): () => void;
  downloadDirectory?(change?: boolean): Promise<string | undefined>;
  attachmentFolderName?(file: File): string | undefined;
  registerAttachmentSource?(file: File): Promise<string | null>;
}
