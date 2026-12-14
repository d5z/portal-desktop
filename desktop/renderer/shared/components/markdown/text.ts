import { marked, type Token, type Tokens } from 'marked';
import { localFileReference, rasterPreviewExtension } from '../../../../shared/files/local';
import { t } from '../../locales/common';

export function safeLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
// Decode Markdown's text entities without parsing or mutating a DOM tree.
export function unescapeText(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (raw, entity: string) => {
    const names: Record<string, string> = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
      nbsp: '\u00a0',
    };
    if (!entity.startsWith('#')) return names[entity.toLowerCase()] ?? raw;
    const value =
      entity[1].toLowerCase() === 'x'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
      ? String.fromCodePoint(value)
      : '\ufffd';
  });
}
// The editor escapes underscores when serializing a draft. Marked then splits
// portal\_work into three tokens. Preserve the word boundary for links and search.
export function joinEscapedIdentifiers(tokens: Token[]): Token[] {
  const underscore = (token: Token) => token.type === 'escape' && token.text === '_';
  if (!tokens.some(underscore)) return tokens;
  const plain = (token: Token): token is Tokens.Text | Tokens.Escape =>
    (token.type === 'text' && !token.tokens) || underscore(token);
  const result: Token[] = [];
  for (const token of tokens) {
    const previous = result.at(-1);
    if (previous && plain(previous) && plain(token)) {
      result[result.length - 1] = {
        type: 'text',
        raw: previous.raw + token.raw,
        text: previous.text + token.text,
      };
    } else result.push(token);
  }
  return result;
}

export function markdownText(
  content: string,
  transformText: (text: string) => string = (text) => text,
): string {
  function text(tokens: Token[], decorate = true): string {
    return joinEscapedIdentifiers(tokens)
      .map((token) => {
        if (token.type === 'image') return unescapeText((token as Tokens.Image).text);
        if (token.type === 'list')
          return (token as Tokens.List).items.map((item) => text(item.tokens, decorate)).join(' ');
        if (token.type === 'table') {
          const table = token as Tokens.Table;
          return [table.header, ...table.rows]
            .map((row) => row.map((cell) => text(cell.tokens, decorate)).join(' '))
            .join(' ');
        }
        if ('tokens' in token && Array.isArray(token.tokens))
          return text(token.tokens, decorate && token.type !== 'link');
        if (token.type === 'html') return '';
        const value = unescapeText(
          ('text' in token ? String(token.text) : token.raw).replace(/\n+/g, ' '),
        );
        return decorate && !['code', 'codespan'].includes(token.type)
          ? transformText(value)
          : value;
      })
      .join(' ');
  }
  return text(marked.lexer(content, { gfm: true, breaks: true }))
    .replace(/\s+/g, ' ')
    .trim();
}

export function isImageOnlyMarkdown(content: string) {
  if (!content.includes('![')) return false;
  const paragraphs = marked
    .lexer(content, { gfm: true, breaks: true })
    .filter((token) => token.type !== 'space' && token.type !== 'def');
  return paragraphs.length > 0 && paragraphs.every((token) => imageParagraph(token));
}

export function localImageLink(token: Token | undefined) {
  if (token?.type !== 'link') return;
  const link = token as Tokens.Link;
  const path = localFileReference(unescapeText(link.href), true);
  if (path && rasterPreviewExtension.test(path)) return { path, name: unescapeText(link.text) };
}

export function imageParagraph(token: Token | undefined) {
  if (token?.type !== 'paragraph') return;
  const images: { src: string; name: string; title?: string }[] = [];
  for (const child of (token as Tokens.Paragraph).tokens) {
    if (child.type === 'br' || (child.type === 'text' && !(child as Tokens.Text).text.trim()))
      continue;
    if (child.type !== 'image') return;
    const image = child as Tokens.Image;
    const src = safeLink(unescapeText(image.href));
    if (!src) return;
    images.push({
      src,
      name: unescapeText(image.text) || t('image'),
      title: image.title || undefined,
    });
  }
  return images.length ? images : undefined;
}
