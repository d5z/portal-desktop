import { Zip, ZipPassThrough } from 'fflate';
import { readZipDirectory } from './local-zip';

// ExcelJS and the slide renderer consume a complete package. Assemble just the parts
// they display, leaving embedded workbooks, videos and other attachments on disk.
export async function localOfficeBlob(
  id: string,
  size: number,
  extension: 'xlsx' | 'pptx',
  mime: string,
) {
  const spreadsheet = extension === 'xlsx';
  const parts = (await readZipDirectory(id, size)).filter(({ name }) => {
    if (name === '[Content_Types].xml' || name === '_rels/.rels') return true;
    if (name.startsWith(spreadsheet ? 'xl/' : 'ppt/') && /\.(xml|rels)$/i.test(name)) return true;
    return (
      !spreadsheet &&
      (name.startsWith('ppt/fonts/') ||
        /^ppt\/media\/.*\.(png|jpe?g|gif|bmp|webp|svg|tiff?|emf|wmf|avif)$/i.test(name))
    );
  });

  // Check the existing worker/slide decoder budgets before fetching any included payload.
  const mib = 1024 * 1024;
  const perEntry = (spreadsheet ? 64 : 32) * mib;
  let remaining = (spreadsheet ? 64 : 256) * mib;
  let media = 192 * mib;
  if (!spreadsheet && parts.length > 4000) throw new Error('Too many slide parts');
  for (const { name, originalSize } of parts) {
    remaining -= originalSize;
    if (name.startsWith('ppt/media/')) media -= originalSize;
    if (originalSize > perEntry || remaining < 0 || media < 0)
      throw new Error('Office part too large');
  }

  // Hand each decoded part to browser storage before reading the next one.
  const blobs: Blob[] = [];
  const zip = new Zip((error, bytes) => {
    if (error) throw error;
    blobs.push(new Blob([bytes]));
  });
  for (const entry of parts) {
    const content = await entry.read(perEntry);
    const part = new ZipPassThrough(entry.name);
    zip.add(part);
    part.push(content, true);
  }
  zip.end();
  return new Blob(blobs, { type: mime });
}
