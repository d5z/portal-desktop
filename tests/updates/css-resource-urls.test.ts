import { expect, it } from 'vitest';
import { createRequire } from 'node:module';

const { cssResourceUrls } = createRequire(import.meta.url)('../../scripts/css-resource-urls.cjs');

it('keeps SVG paint references inside the data URL and checks the following file', () => {
  const svg = "data:image/svg+xml,%3Cpath fill='url(%23stockLight)' stroke='url(%23rim)'/%3E";
  expect(cssResourceUrls(`.fold { background: url("${svg}"), url('./paper (2).png'); }`))
    .toEqual([svg, './paper (2).png']);
});

it('collects local URLs in variables, nested functions and fonts but skips text and comments', () => {
  expect(cssResourceUrls(`
    /* url(comment) */
    .icon { --icon: url(./icon.svg); background: image-set(url(./large.png) 2x); content: "url(text)"; }
    @font-face { src: url(../fonts/body.woff2) format('woff2'); }
  `)).toEqual(['./icon.svg', './large.png', '../fonts/body.woff2']);
});
