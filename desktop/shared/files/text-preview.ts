export type TextPreviewEncoding = 'utf-8' | 'utf-16le' | 'utf-16be';
export const textPreviewProbeSize = 8192;

// Reject known binary formats and local credentials before a preview reads any bytes.
// Other names (including custom suffixes and extensionless files) are decided by content.
const nonTextExtensions = new Set([
  ...'exe dll dylib so o class wasm pyc dmg iso msi apk jar bin db sqlite sqlite3'.split(' '),
  ...'woff woff2 otf ttf eot ico bmp tif tiff avif heic psd png jpg jpeg jfif gif webp svg'.split(
    ' ',
  ),
  ...'mp3 mp4 m4a m4v mov mkv avi webm wav aac flac ogg oga opus'.split(' '),
  ...'gz xz bz2 tar tgz zst 7z rar zip doc xls ppt ods odt odp pdf docx xlsx pptx'.split(' '),
]);
const credentials =
  /^(?:\.portal-(?:connection\.url|(?:launch|status)-nonce)|connection\.(?:url|dpapi)|(?:desktop-portal|portal|home-portal-.+)\.toml|\.netrc|\.npmrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519))$/i;

export function mayPreviewAsText(path: string) {
  const name = path.split(/[\\/]/).pop()!;
  if (/^\.env(?:\.|$)/i.test(name)) return /\.(?:example|sample|template)$/i.test(name);
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return (
    !credentials.test(name) &&
    !nonTextExtensions.has(extension) &&
    !Object.hasOwn(Object.prototype, extension)
  );
}

/** Inspect only the prefix. A probe may end halfway through a UTF-8 or UTF-16 character. */
export function detectTextEncoding(
  sample: Uint8Array,
  fileSize: number,
): TextPreviewEncoding | undefined {
  const encoding =
    sample[0] === 0xff && sample[1] === 0xfe
      ? 'utf-16le'
      : sample[0] === 0xfe && sample[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  if (encoding !== 'utf-8' && fileSize % 2) return;
  const prefix = sample.subarray(0, textPreviewProbeSize);
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(prefix, {
      stream: prefix.length < fileSize,
    });
  } catch {
    return;
  }
  if (/-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----/.test(text)) return;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 32 && (code < 8 || code > 13) && code !== 27) return;
  }
  return encoding;
}
