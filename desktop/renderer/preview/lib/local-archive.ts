import { strFromU8, unzipSync } from 'fflate';
import { maxArchiveEntries, maxArchiveNames, readZipDirectory } from './local-zip';

const documentPath = 'word/document.xml';
const maxDocumentBytes = 8 * 1024 * 1024;

export async function readLocalArchive(id: string, size: number, extension: 'zip' | 'docx') {
  const entries = await readZipDirectory(id, size);
  if (extension === 'zip') return entries.map((entry) => entry.name).join('\n');
  const documents = entries.filter((entry) => entry.name === documentPath);
  if (documents.length !== 1) throw new Error('Invalid Word document');
  return wordDocumentPreview(await documents[0].read(maxDocumentBytes));
}

// ZIP previews only enumerate names. For Word, read the document body without
// following relationships, rendering embedded markup or extracting files to disk.
export function localArchiveText(bytes: Uint8Array, extension: 'zip' | 'docx') {
  const names: string[] = [];
  let count = 0;
  let size = 0;
  const entries = unzipSync(bytes, {
    filter(file) {
      if (++count > maxArchiveEntries) throw new Error('Too many archive entries');
      if (extension === 'zip') {
        size += file.name.length;
        if (size > maxArchiveNames) throw new Error('Archive listing too large');
        names.push(file.name);
        return false;
      }
      if (file.name !== documentPath) return false;
      size += file.compression === 0 ? file.size : file.originalSize;
      if (size > maxDocumentBytes) throw new Error('Document body too large');
      return true;
    },
  });
  if (extension === 'zip') return names.join('\n');
  return wordDocumentPreview(entries[documentPath]);
}

function wordDocumentPreview(bytes: Uint8Array | undefined) {
  const xml = bytes && strFromU8(bytes);
  if (!xml || xml.includes('<!DOCTYPE')) throw new Error('Invalid Word document');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (root.localName !== 'document' || document.querySelector('parsererror'))
    throw new Error('Invalid Word document');
  const text: string[] = [];
  let hasTrackedChanges = false;
  let deletion: Element | undefined;
  for (const node of root.getElementsByTagNameNS(root.namespaceURI, '*')) {
    if (deletion?.contains(node)) continue;
    deletion = undefined;
    if (node.localName === 'del' || node.localName === 'moveFrom') {
      // A deleted row is marked in its properties, before the cells it removes.
      const properties = node.parentElement;
      const row = properties?.parentElement;
      deletion = properties?.localName === 'trPr' && row?.localName === 'tr' ? row : node;
    }
    if (deletion || node.localName === 'ins' || node.localName === 'moveTo')
      hasTrackedChanges = true;
    else if (node.localName === 't') text.push(node.textContent || '');
    else if (node.localName === 'tab') text.push('\t');
    else if (node.localName === 'br' || node.localName === 'p') text.push('\n');
  }
  return { text: text.join('').trim(), hasTrackedChanges };
}
