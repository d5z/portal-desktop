import { afterEach, expect, it, vi } from 'vitest';
import { parseZip, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer';
import ExcelJS from 'exceljs';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { localFileChunkSize } from '../../desktop/shared/files/local';
import { localOfficeBlob } from '../../desktop/renderer/preview/lib/local-office';
import { readWorkbook } from '../../desktop/renderer/preview/lib/xlsx-data';

afterEach(() => {
  vi.unstubAllGlobals();
});

function source(bytes: Uint8Array) {
  const reads: { offset: number; length: number }[] = [];
  vi.stubGlobal('window', {
    beings: {
      async readLocalFileChunk(id: string, offset: number, length: number) {
        expect(id).toBe('office');
        expect(offset).toBeGreaterThanOrEqual(0);
        expect(length).toBeGreaterThan(0);
        expect(length).toBeLessThanOrEqual(localFileChunkSize);
        expect(offset + length).toBeLessThanOrEqual(bytes.length);
        reads.push({ offset, length });
        return bytes.slice(offset, offset + length);
      },
    },
  });
  return reads;
}

it('loads cells, formulas and sheets from a large ExcelJS package without reading its image', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('报告');
  sheet.addRow(['摘要', 0, { formula: '40+2', result: 42 }]);
  workbook.addWorksheet('复核').getCell('B1').value = false;
  const imageId = workbook.addImage({
    base64:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6b0sAAAAASUVORK5CYII=',
    extension: 'png',
  });
  sheet.addImage(imageId, 'A3:B4');
  const parts = unzipSync(
    new Uint8Array((await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer),
  );
  const imageName = 'xl/media/image1.png';
  const image = new Uint8Array(localFileChunkSize * 3);
  image.set(parts[imageName]);
  delete parts[imageName];
  // Place the stored media first, so touching it is visible in the read offsets.
  const bytes = zipSync({ [imageName]: [image, { level: 0 }], ...parts });
  const reads = source(bytes);
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const blob = await localOfficeBlob('office', bytes.length, 'xlsx', mime);
  expect(blob.type).toBe(mime);
  const data = await blob.arrayBuffer();
  expect(unzipSync(new Uint8Array(data))[imageName]).toBeUndefined();
  const sheets = await readWorkbook(data);
  expect(sheets.map((row) => row.name)).toEqual(['报告', '复核']);
  expect(sheets[0].rows[0]).toEqual([
    { text: '摘要' },
    { text: '0' },
    { text: '42', formula: '40+2' },
  ]);
  expect(sheets[1].rows[0][1].text).toBe('FALSE');
  expect(reads.every(({ offset }) => offset >= 30 + imageName.length + image.length)).toBe(true);
  expect(reads.reduce((size, read) => size + read.length, 0)).toBeLessThan(localFileChunkSize);
});

it('keeps slide XML, relationships, fonts and paged images, skipping video and embedded files', async () => {
  const ignored = {
    'ppt/media/video1.mp4': new Uint8Array(localFileChunkSize * 2),
    'ppt/embeddings/sheet.xlsx': new Uint8Array(localFileChunkSize),
  };
  const image = new Uint8Array(localFileChunkSize + 31);
  image[image.length - 1] = 23;
  const selected = {
    '[Content_Types].xml': strToU8('<Types/>'),
    '_rels/.rels': strToU8('<Relationships/>'),
    'ppt/presentation.xml': strToU8('<p:presentation/>'),
    'ppt/_rels/presentation.xml.rels': strToU8('<Relationships/>'),
    'ppt/slides/slide1.xml': strToU8('<p:sld/>'),
    'ppt/slides/_rels/slide1.xml.rels': strToU8('<Relationships/>'),
    'ppt/fonts/font1.fntdata': strToU8('font'),
    'ppt/media/image1.png': image,
  };
  const bytes = zipSync({ ...ignored, ...selected }, { level: 0 });
  const reads = source(bytes);
  const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const blob = await localOfficeBlob('office', bytes.length, 'pptx', mime);
  expect(blob.type).toBe(mime);
  const data = await blob.arrayBuffer();
  expect(Object.keys(unzipSync(new Uint8Array(data))).sort()).toEqual(Object.keys(selected).sort());
  const ppt = await parseZip(data, RECOMMENDED_ZIP_LIMITS);
  expect(ppt.slides.get('ppt/slides/slide1.xml')).toBe('<p:sld/>');
  expect(Buffer.compare(ppt.media.get('ppt/media/image1.png')!, image)).toBe(0);
  const skipped = Object.entries(ignored).reduce(
    (n, [name, part]) => n + 30 + name.length + part.length,
    0,
  );
  expect(reads.every(({ offset }) => offset >= skipped)).toBe(true);
  expect(reads.some(({ length }) => length === localFileChunkSize)).toBe(true);
});

it('refuses corrupt Deflate data in a selected slide instead of silently dropping it', async () => {
  const name = 'ppt/slides/slide1.xml';
  const bytes = zipSync({ [name]: strToU8('<p:sld/>'.repeat(100)) });
  bytes[30 + name.length] = 0x07; // Reserved Deflate block type.
  const reads = source(bytes);
  await expect(localOfficeBlob('office', bytes.length, 'pptx', '')).rejects.toThrow();
  expect(reads.some(({ offset }) => offset === 30 + name.length)).toBe(true);
});

it.each([
  ['xlsx', 'xl/worksheets/sheet1.xml', 64 * 1024 * 1024],
  ['pptx', 'ppt/slides/slide1.xml', RECOMMENDED_ZIP_LIMITS.maxEntryUncompressedBytes],
] as const)(
  'refuses an oversized %s part before requesting its contents',
  async (extension, name, limit) => {
    const bytes = zipSync({ [name]: strToU8('xml') });
    const data = new DataView(bytes.buffer);
    const directory = data.getUint32(bytes.length - 6, true);
    data.setUint32(directory + 24, limit + 1, true);
    const reads = source(bytes);
    await expect(localOfficeBlob('office', bytes.length, extension, '')).rejects.toThrow(
      'too large',
    );
    expect(reads.every(({ offset }) => offset >= directory)).toBe(true);
  },
);
