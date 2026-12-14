import { Fragment, useMemo, type ReactNode } from 'react';
import hljs from 'highlight.js/lib/common';
import type { Emitter } from 'highlight.js';

interface Scope {
  scope?: string;
  children: (Scope | string)[];
}
/** The pinned highlight.js emitter API writes a token tree, consumed by React. */
class ReactEmitter implements Emitter {
  root: Scope = { children: [] };
  stack = [this.root];
  addText(text: string) {
    this.stack.at(-1)!.children.push(text);
  }
  // The parser also calls openNode/closeNode directly for grammar modes.
  // These methods are required even though highlight.js omits them from Emitter.
  startScope(scope: string) {
    this.openNode(scope);
  }
  endScope() {
    this.closeNode();
  }
  openNode(scope: string) {
    const node: Scope = { scope, children: [] };
    this.stack.at(-1)!.children.push(node);
    this.stack.push(node);
  }
  closeNode() {
    if (this.stack.length > 1) this.stack.pop();
  }
  __addSublanguage(emitter: Emitter, language: string) {
    const node = (emitter as ReactEmitter).root;
    if (language) node.scope = `language:${language}`;
    this.stack.at(-1)!.children.push(node);
  }
  finalize() {
    this.stack = [this.root];
  }
  toHTML() {
    return '';
  }
}
const highlighter = hljs;
highlighter.configure({ __emitter: ReactEmitter });
function render(node: Scope | string, key = 0): ReactNode {
  if (typeof node === 'string') return node;
  const children = node.children.map((child, i) => render(child, i));
  if (!node.scope) return <Fragment key={key}>{children}</Fragment>;
  const [first, ...rest] = node.scope.split('.');
  const className = node.scope.startsWith('language:')
    ? node.scope.replace('language:', 'language-')
    : [`hljs-${first}`, ...rest.map((part, i) => part + '_'.repeat(i + 1))].join(' ');
  return (
    <span key={key} className={className}>
      {children}
    </span>
  );
}
export function HighlightedCode({ text, language }: { text: string; language: string }) {
  const nodes = useMemo(() => {
    try {
      // Unknown languages remain readable without scanning every grammar.
      if (!highlighter.getLanguage(language)) return text;
      const result = highlighter.highlight(text, { language });
      // Safe mode returns errors with a partial emitter instead of throwing.
      // React must fall back to the source, not the incomplete token tree.
      if (result.errorRaised || result.illegal) return text;
      return render((result._emitter as ReactEmitter).root);
    } catch {
      return text;
    }
  }, [text, language]);
  return <>{nodes}</>;
}
