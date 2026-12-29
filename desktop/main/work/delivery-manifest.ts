import path from 'node:path';
import type { MarkedToken, Token, Tokens } from 'marked';
import { deliveryFileReference } from '../../shared/files/local';
import { isWindowsFileLink, lexFileMarkdown } from '../../shared/files/markdown';
import type { WorkDeliveryFile } from '../../shared/work/domain';

type Scope = 'delivery' | 'reference' | 'unlabelled';
const output = /^(?:新增文件|交付文件|交付物|本轮交付|deliverables?)$/i;
const reference =
  /^(?:参考(?:资料|文件|文档|输入)?|(?:原始)?输入(?:文件|数据)?|来源|其他任务|(?:正文|输入)?示例|示例输入|references?|examples?|inputs?|sources?)$/i;
const fileField = /^(?:新增文件|交付文件|文件(?:路径)?|files?|paths?)$/i;
const extension =
  /\.(?:html?|md|markdown|txt|pdf|pptx?|docx?|xlsx?|csv|json|png|jpe?g|gif|webp|svg|zip|css|[jt]sx?|py|rs|ya?ml|log|sh|sql)$/i;
const field = /^[（(]?([\p{L}\p{N} _-]{2,32}?)\s*(?:[（(][^）)\n]*[）)]\s*)?[:：](?!\/\/)\s*/u;
const filePart = /^(?:主件|报告|附件|另附|附录|校验文件|文件)$/;
const pathLike = /^(?:file:|[a-z]:[\\/]|\.{0,2}[\\/])|\]\[|%[01][a-f\d]/i;

function fieldName(text: string) {
  return text
    .replace(/\*\*|__/g, '')
    .replace(/[:：]?\s*$/, '')
    .replace(/\s*[（(][^()（）]*[）)]$/, '')
    .trim();
}

function role(text: string): Scope | undefined {
  const label = fieldName(text);
  if (output.test(label)) return 'delivery';
  if (reference.test(label)) return 'reference';
}

// Follow Markdown containers. A field changes its own value and descendants, never its siblings.
export function deliveryManifest(summary: string) {
  const declared: string[] = [];
  const links = new Set<string>();
  const standalone = new Set<string>();
  const inferred = new Set<string>();
  const omit = new Set<string>();
  const literals = new Set<string>();
  let hasDeclaration = false;
  let expectedFile: string | undefined;
  let invalid: string | undefined;
  let invalidFallback: string | undefined;

  const badLink = (href: string, scope: Scope) => {
    if (scope === 'reference') return;
    const local = pathLike.test(href) || isWindowsFileLink(href);
    if (!local && /^(?:[a-z][a-z\d+.-]*:|#)/i.test(href)) return;
    if (scope === 'delivery') invalid ??= href;
    else if (local || extension.test(href)) invalidFallback ??= href;
  };
  const inline = (tokens: Token[], parent: Scope, initial = parent) => {
    let scope = initial;
    // Pi also reports bare files on their own lines. A clause ending in e.g. Node.js is prose.
    const lines = new Set(
      tokens
        .map((token) => (token.type === 'strong' || token.type === 'em' ? token.text : token.raw))
        .join('')
        .split('\n')
        .map((line) => line.trim()),
    );
    // A code span can be the entire value of a field or list entry. In the
    // middle of a sentence it may simply be an expression such as Math.PI.
    const fileValues = new Set<string>();
    for (const line of lines) {
      const names = line
        .replace(/[。.!！]$/, '')
        .split(/[。，,、；;]|\s+(?:和|及|and)\s+/i)
        .map((part) => {
          const value = part.trim();
          const label = field.exec(value)?.[1];
          return label && (role(label) || filePart.test(label) || fileField.test(label))
            ? value.replace(field, '')
            : value;
        });
      const list = names.length > 1 && names.every((name) => deliveryFileReference(name));
      for (const name of names) if (list || name.startsWith('`')) fileValues.add(name);
    }
    let text = '';
    const flush = () => {
      if (!text) return;
      // Comments belong to their field name, including punctuation inside them.
      const content = text.replace(/([\p{L}\p{N}])[（(][^）)\n]*[）)](?=\s*[:：])/gu, '$1');
      for (let part of content.split(/(\.\s|[。！？!，,；;\n])/)) {
        part = part.trim();
        if (!part || /^[，,；;]$/.test(part)) continue;
        if (/^[。.！？!]$/.test(part)) {
          scope = initial;
          continue;
        }
        const prefix = /^file:/i.test(part) ? null : field.exec(part);
        const label = prefix?.[1] || part;
        const kind =
          /^已新建(?:\s|$)/.test(part) || (declared.length && /^另附/.test(part))
            ? 'delivery'
            : role(label);
        if (parent !== 'reference') {
          if (kind) {
            scope = kind;
            if (scope === 'delivery') {
              hasDeclaration = true;
              if (fileField.test(label)) expectedFile = label;
            }
          } else if (
            /^(?:参考了|来源为|(?:参考|来源|正文示例|输入示例|示例输入|references?|examples?)\s)/i.test(
              part,
            )
          ) {
            scope = 'reference';
          } else if (prefix) {
            scope =
              hasDeclaration && (filePart.test(label) || fileField.test(label))
                ? 'delivery'
                : 'unlabelled';
          }
        }
        const value = prefix ? part.slice(prefix[0].length) : part.replace(/^已新建\s+/, '');
        // Invalid Markdown destinations remain in text or escape tokens.
        if (value.includes('](')) {
          for (const [, href] of value.matchAll(/\]\([ \t]*<?([^)\n]*)/g))
            badLink(href || value, scope);
          omit.add(value);
          continue;
        }
        // A conjunction separates filenames only after a file, never after prose.
        for (const entry of value.split(/、|(?<=\.[a-z\d]{1,16}|SUMS)\s+(?:和|及|and)\s+/i)) {
          if (/\.\d+$/.test(entry) && !pathLike.test(entry)) continue;
          const file = deliveryFileReference(entry);
          if (!file) {
            if (scope !== 'delivery') continue;
            if (pathLike.test(entry) || /^\.[\w-]+$/.test(entry)) badLink(entry, scope);
            else if (declared.length && !prefix && !kind) {
              // Only separators and file labels continue an enumeration.
              // A new prose clause can mention files without declaring them.
              const next = entry.trim().replace(/^(?:和|及|以及|与|and\b|&|\+)\s*/i, '');
              if (next && !filePart.test(next)) scope = 'unlabelled';
            }
            continue;
          }
          // Preserve spaces in paths and file fields, without treating a sentence
          // in a delivery section as a multi-word filename.
          const ambiguous = /^[^\\/]*\s/.test(entry);
          if (
            ambiguous &&
            !lines.has(part) &&
            !fileValues.has(entry) &&
            !fileField.test(label) &&
            !filePart.test(label)
          )
            continue;
          // Do not redact arbitrary text just because its last word has a dot.
          if (pathLike.test(entry) || isWindowsFileLink(entry)) omit.add(entry);
          else if (scope !== 'unlabelled' || filePart.test(label)) literals.add(entry);
          if (scope === 'delivery') declared.push(file);
          else if (
            scope === 'unlabelled' &&
            (prefix ? filePart.test(label) : lines.has(entry)) &&
            (extension.test(entry) ||
              path.isAbsolute(entry) ||
              (entry === summary.trim() && !path.extname(entry)))
          ) {
            // A bare name containing spaces may also be an unpunctuated sentence.
            if (!prefix && ambiguous) inferred.add(file);
            else {
              standalone.add(file);
              literals.add(entry);
            }
          }
        }
      }
      text = '';
    };
    const visit = (entries: Token[]) => {
      for (const entry of entries) {
        if (entry.type === 'text' || entry.type === 'escape') text += entry.raw;
        else if (entry.type === 'strong' || entry.type === 'em' || entry.type === 'del')
          visit(entry.tokens!);
        else {
          flush();
          if (entry.type === 'link' || entry.type === 'image') {
            const file = deliveryFileReference(entry.href, true);
            if (file || !/^(?:https?:|mailto:|#)/i.test(entry.href)) omit.add(entry.raw);
            if (scope === 'reference' || (entry.type === 'image' && scope !== 'delivery')) continue;
            if (!file) badLink(entry.href || entry.raw, scope);
            else if (scope === 'delivery') declared.push(file);
            else links.add(file);
          } else if (entry.type === 'codespan') {
            const file = /\.\d+$/.test(entry.text) ? undefined : deliveryFileReference(entry.text);
            if (!file) {
              if (scope === 'delivery' && pathLike.test(entry.text)) badLink(entry.text, scope);
              continue;
            }
            const pathInCode = /[\\/]/.test(file);
            if (scope === 'unlabelled') {
              if (pathInCode || (declared.length && extension.test(file))) omit.add(entry.raw);
              if (extension.test(entry.text)) inferred.add(file);
              continue;
            }
            // A heading alone does not turn code in a sentence into a file declaration.
            const inField = initial !== 'delivery' && extension.test(file);
            if (!pathInCode && !fileValues.has(entry.raw) && !inField) continue;
            omit.add(entry.raw);
            if (scope === 'delivery') declared.push(file);
          }
        }
      }
    };
    visit(tokens);
    flush();
    return scope;
  };

  const table = (block: Tokens.Table, parent: Scope) => {
    const headers = block.header.map((cell) => fieldName(cell.text));
    const hasFiles = headers.some((label) => fileField.test(label));
    const delivery = headers.some((label) => output.test(label)) || hasFiles;
    const scope = delivery && parent !== 'reference' ? 'delivery' : parent;
    if (scope === 'delivery' && delivery && !block.rows.length) {
      hasDeclaration = true;
      invalid ??= headers.find(Boolean) || block.raw;
    }
    // GFM also pads trailing prose (including a closing status line) with empty cells.
    const lines = block.raw.split('\n').slice(2);
    for (const [rowIndex, row] of block.rows.entries()) {
      const key = role(row[0].text);
      const skipRow = scope === 'reference' || key === 'reference';
      const start = declared.length;
      const dataRow = !skipRow && lines[rowIndex]?.includes('|');
      // A table containing only references must not displace a standalone delivery.
      if (!skipRow && (dataRow || row.length === 1) && (key === 'delivery' || delivery))
        hasDeclaration = true;
      for (const [index, cell] of row.entries()) {
        const label = headers[index];
        const fileColumn = fileField.test(label);
        const skip =
          skipRow ||
          reference.test(label) ||
          (hasFiles && !fileColumn && !filePart.test(label) && !output.test(label));
        const before = declared.length;
        inline(cell.tokens, skip ? 'reference' : (key ?? scope));
        const primary = !hasFiles && scope === 'delivery' && /^主件$/.test(label);
        if (dataRow && (fileColumn || primary) && before === declared.length)
          invalid ??= cell.text || row[0].text || label;
      }
      // A valid attachment cannot fill another row's missing primary cell.
      const fileRow = scope === 'delivery' && filePart.test(fieldName(row[0].text));
      if (dataRow && (key === 'delivery' || delivery || fileRow) && start === declared.length)
        invalid ??= row[0].text || headers.find(Boolean) || block.raw;
    }
  };
  const blocks = (entries: Token[], parent: Scope) => {
    const headings: { depth: number; scope: Scope }[] = [];
    let section: Scope | undefined;
    for (const block of entries as MarkedToken[]) {
      if (block.type === 'space') continue;
      if (block.type === 'heading') {
        while (headings.length && headings.at(-1)!.depth >= block.depth) headings.pop();
        const base = headings.at(-1)?.scope ?? parent;
        const scope = base === 'reference' ? base : (role(block.text) ?? base);
        headings.push({ depth: block.depth, scope });
        inline(block.tokens, scope);
        section = undefined;
        continue;
      }
      const base = headings.at(-1)?.scope ?? parent;
      const scope = section ?? base;
      if (block.type === 'list') {
        for (const item of block.items) blocks(item.tokens, scope);
      } else if (block.type === 'blockquote') blocks(block.tokens, scope);
      else if (block.type === 'table') table(block, scope);
      else if ((block.type === 'paragraph' || block.type === 'text') && block.tokens) {
        const label = role(block.text);
        const prefix = field.exec(block.text);
        const initial = prefix && role(prefix[1]);
        const end = inline(block.tokens, base, initial || label ? base : scope);
        if (block.type === 'text' || label || /[:：]\s*(?:\*\*)?$/.test(block.text)) section = end;
        else if (
          end === 'delivery' ||
          (initial === 'delivery' && end === 'reference' && base !== 'reference')
        )
          section = 'delivery';
      }
    }
  };
  blocks(lexFileMarkdown(summary), 'unlabelled');
  const explicit = hasDeclaration ? new Set(declared) : new Set([...links, ...standalone]);
  const guess = !hasDeclaration && !explicit.size;
  return {
    references: [...(guess ? inferred : explicit)],
    inferred: guess,
    invalid: hasDeclaration
      ? (invalid ?? (!declared.length ? expectedFile : undefined))
      : invalidFallback,
    omit,
    literals,
  };
}

/** A report may supply notes, never a second set of paths alongside the bound snapshots. */
export function deliveryNotes(summary: string, files: readonly WorkDeliveryFile[] = []) {
  const { omit, literals } = deliveryManifest(summary);
  // A source can be embedded directly in prose, without whitespace or Markdown delimiters.
  for (const { source, name } of files) {
    omit.add(source);
    omit.add('`' + name + '`');
    literals.add(name);
  }
  let notes = summary.replace(/^ {0,3}\[[^\]\n]+\]:(?![ \t]*<?https?:).*$/gim, '');
  for (const raw of [...omit].sort((a, b) => b.length - a.length))
    notes = notes.replaceAll(raw, '');
  // A relative filename can also be a suffix in a web link or a longer name.
  const component = /[\p{L}\p{N}_./\\-]/u;
  for (const name of literals)
    notes = notes.replaceAll(name, (match, index) =>
      component.test(notes[index - 1] ?? '') || component.test(notes[index + name.length] ?? '')
        ? match
        : '',
    );
  // Also suppress prose lines that still contain a literal local path.
  return notes
    .split('\n')
    .filter((line) => !/(?:^|[\s（("：])(?:file:|[a-z]:[\\/]|\/(?!\/)|\.{1,2}[\\/])\S/i.test(line))
    .join('\n')
    .trim();
}
