import { strFromU8, unzipSync } from 'fflate';

// ZIP previews only enumerate names. For Word, read the document body without
// following relationships, rendering embedded markup or extracting files to disk.
export function localArchiveText(bytes: Uint8Array, extension: 'zip' | 'docx') {
  const names: string[] = [];
  const documentPath = 'word/document.xml';
  let count = 0;
  let size = 0;
  const entries = unzipSync(bytes, {
    filter(file) {
      if (++count > 10_000) throw new Error('Too many archive entries');
      if (extension === 'zip') {
        size += file.name.length;
        if (size > 2 * 1024 * 1024) throw new Error('Archive listing too large');
        names.push(file.name);
        return false;
      }
      if (file.name !== documentPath) return false;
      size += file.originalSize;
      if (size > 8 * 1024 * 1024) throw new Error('Document body too large');
      return true;
    },
  });
  if (extension === 'zip') return names.join('\n');
  const xml = entries[documentPath] && strFromU8(entries[documentPath]);
  if (!xml || xml.includes('<!DOCTYPE')) throw new Error('Invalid Word document');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (root.localName !== 'document' || document.querySelector('parsererror'))
    throw new Error('Invalid Word document');
  const text: string[] = [];
  for (const node of root.getElementsByTagNameNS(root.namespaceURI, '*')) {
    if (node.localName === 't') text.push(node.textContent || '');
    else if (node.localName === 'tab') text.push('\t');
    else if (node.localName === 'br' || node.localName === 'p') text.push('\n');
  }
  return text.join('').trim();
}
