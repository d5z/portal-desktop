import { Lexer, Tokenizer, type Links } from 'marked';

export function isWindowsFileLink(href: string) {
  if (/^(?:[a-z]:\\|\\\\)/i.test(href)) return true;
  if (/^(?:[a-z][a-z\d+.-]+:|[/#])/i.test(href) && !/^file:/i.test(href)) return false;
  // A mixed directory such as out\_rev/file.txt must keep both separators.
  // Ordinary filename escapes such as docs/report\(rev\).md still go to Marked.
  return /\\(?:[^\p{P}\p{S}]|%[\da-f]{2}|[^\\/]+\/|\.[^\\/]*\\|\([^\\/]*\)\\)/iu.test(href);
}

class FileTokenizer extends Tokenizer {
  override link(src: string) {
    const match = this.rules.inline.link.exec(src);
    if (!match) return;
    const [raw, label, destination] = match;
    const href = destination.replace(this.rules.other.hrefBrackets, '$1');
    if (!isWindowsFileLink(href)) return super.link(src);

    // Marked skips \( while balancing parentheses and unescapes \. later.
    // Mask only the destination, keeping offsets so adjacent links and raw
    // spans used for streaming and delivery notes still match the source.
    const start = raw.indexOf(destination, label.length + 2);
    const token = super.link(
      raw.slice(0, start) +
        destination.replaceAll('\\', '/') +
        raw.slice(start + destination.length),
    );
    // The initial regex can include adjacent links. Only the balanced
    // destination may decide whether this link uses Windows separators.
    if (!token || !isWindowsFileLink(href.slice(0, token.href.length))) return super.link(src);
    token.raw = src.slice(0, token.raw.length);
    token.href = href.slice(0, token.href.length);
    return token;
  }

  override def(src: string) {
    const token = super.def(src);
    if (token) {
      const href = this.rules.block.def.exec(src)![2].replace(this.rules.other.hrefBrackets, '$1');
      if (isWindowsFileLink(href)) token.href = href;
    }
    return token;
  }
}

export function lexFileMarkdown(source: string, breaks = false, references?: Links) {
  const lexer = new Lexer({ gfm: true, breaks, tokenizer: new FileTokenizer() });
  if (references) lexer.tokens.links = { ...references };
  return lexer.lex(source);
}
