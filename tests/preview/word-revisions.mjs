import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';

export async function checkWordRevisions(preview) {
  const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const strict = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
  const term = '<w:r><w:t>10 个工作日</w:t></w:r>';
  const removed = '<w:del><w:r><w:delText>5 个工作日</w:delText><w:br/></w:r></w:del>';
  const document = (body) => `<w:document xmlns:w="${main}"><w:body>${body}</w:body></w:document>`;
  const paragraph = (runs) => document(`<w:p>${runs}</w:p>`);
  const revised = paragraph(`${removed}<w:ins>${term}</w:ins>`);
  const accepted = paragraph(term);
  const moved = paragraph(`<w:moveFrom w:id="1">${term}</w:moveFrom>
    <w:r><w:t>期限为</w:t></w:r><w:moveTo w:id="2">${term}</w:moveTo>`);
  const deletedRow = document(`<w:tbl>
    <w:tr><w:trPr><w:del w:id="3"/></w:trPr>
      <w:tc><w:p><w:r><w:t>5 个工作日</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>旧条款</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr><w:tc><w:p>${term}</w:p></w:tc></w:tr>
  </w:tbl>`);
  const notice = {
    zh: '文档含有待审修订。预览显示修改后的内容，请打开原件审阅。',
    en: 'This document has pending tracked changes. The preview shows the edited text. Open the original to review the changes.',
  };
  for (const locale of ['zh', 'en']) {
    for (const chunked of [false, true]) {
      const pair = [[revised, true], [accepted, false]];
      if (locale === 'en') pair.reverse();
      for (const [xml, tracked, text = '10 个工作日'] of [
        ...pair, ...pair,
        [moved, true, '期限为10 个工作日'],
        [deletedRow, true],
        [paragraph(`<w:ins>${term}</w:ins>`).replaceAll('w:', 'a:').replace('xmlns:w', 'xmlns:a'), true],
        [paragraph(`<w:r><w:t>A</w:t></w:r>${removed}<w:r><w:t>B</w:t></w:r>`)
          .replace(main, strict).replaceAll('w:', '').replace('xmlns:w', 'xmlns'), true, 'AB'],
        [paragraph(`<x:del xmlns:x="urn:other"/>${term}`), false],
      ]) {
        const bytes = zipSync({
          'word/document.xml': strToU8(xml),
          ...(chunked && { 'word/media/unused.png': [new Uint8Array(512 * 1024), { level: 0 }] }),
        });
        const result = await preview(bytes, locale);
        assert.equal(result.text, text);
        assert.deepEqual(result.status, tracked ? [notice[locale]] : []);
        assert.equal(result.chunkBytes > 0, chunked);
        assert.ok(result.chunkBytes < bytes.length);
      }
    }
  }
}
