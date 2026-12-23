import { useLocale } from '../../shared/hooks/use-locale';
import { t } from '../../locales/chat';
import { Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { AllSelection, Plugin, Selection, type EditorState } from '@tiptap/pm/state';
import {
  availableComposerCommands,
  leadingComposerToken,
  matchesComposerToken,
} from '../models/composer-commands';
import { ComposerMenuIcon } from '../../shared/icons/composer-menu';
import { workDraftReference, workMentionMarkdown } from '../../shared/lib/navigation';
import { Icon } from '../../shared/icons/icon';
import styles from './work-draft-references.module.scss';

export type WorkReferencePresentation = (
  href: string,
) => { context: string; open: () => void } | undefined;

const nodeName = 'composerCommand';
const commandFor = (token: string, feedback = false, computerUse = true) =>
  availableComposerCommands(true, feedback, computerUse).find((command) =>
    matchesComposerToken(command, token),
  );

/** Keep slash source and Work references in Markdown while presenting them as atomic labels. */
function normalizeCommands(state: EditorState, feedback: boolean, computerUse: boolean) {
  const existing: { from: number; to: number; token: string }[] = [];
  const workMentions: { from: number; to: number; token: string; href: string }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === nodeName && !node.attrs.href)
      existing.push({ from: pos, to: pos + node.nodeSize, token: node.attrs.token });
    if (node.text?.startsWith('@')) {
      const href = node.marks.find((mark) => mark.type.name === 'link')?.attrs.href;
      if (href && workDraftReference(href))
        workMentions.push({ from: pos, to: pos + node.nodeSize, token: node.text, href });
    }
  });
  const desired: { from: number; to: number; token: string; id: string }[] = [];
  const first = state.doc.firstChild;
  if (first?.type.name === 'paragraph') {
    let source = '';
    const positions: number[] = [];
    first.forEach((node, offset) => {
      const from = offset + 1;
      const text = node.marks.length
        ? '\ufffc'
        : node.isText
          ? node.text!
          : node.type.name === nodeName && !node.attrs.href
            ? String(node.attrs.token)
            : '\ufffc';
      for (let i = 0; i < text.length; i++)
        positions[source.length + i] = from + (node.isText ? i : 0);
      source += text;
      positions[source.length] = from + node.nodeSize;
    });
    let cursor = source.length - source.trimStart().length;
    for (let match; (match = leadingComposerToken(source.slice(cursor)));) {
      const token = match[1];
      const command = commandFor(token, feedback && !desired.length, computerUse);
      if (!command) break;
      const from = positions[cursor];
      const to = positions[cursor + token.length];
      // An unfinished token stays editable while the slash picker is filtering.
      if (
        !match[2] &&
        command.id !== 'computer-use' &&
        !existing.some((node) => node.from === from && node.to === to)
      )
        break;
      desired.push({ from, to, token, id: command.id });
      if (command.id === 'feed') break;
      cursor += match[0].length;
    }
  }
  const changes = [
    ...existing
      .filter((node) => !desired.some((next) => next.from <= node.from && next.to >= node.to))
      .map((node) => ({ ...node, content: state.schema.text(node.token) })),
    ...desired
      .filter((node) => !existing.some((prev) => prev.from === node.from && prev.to === node.to))
      .map((node) => ({
        ...node,
        content: state.schema.nodes[nodeName].create({ id: node.id, token: node.token }),
      })),
    ...workMentions.map(({ from, to, token, href }) => ({
      from,
      to,
      content: state.schema.nodes[nodeName].create({ token, href }),
    })),
  ];
  if (!changes.length) return null;
  const tr = state.tr;
  for (const change of changes.sort((a, b) => b.from - a.from))
    tr.replaceWith(change.from, change.to, change.content);
  return tr;
}

function CommandLabel({ node, selected, extension, editor, getPos }: NodeViewProps) {
  useLocale();

  const command = commandFor(node.attrs.token, node.attrs.id === 'feed');
  const mention = !!node.attrs.href;
  const reference = mention ? extension.options.workReference?.(node.attrs.href) : undefined;
  if (reference) {
    const title = String(node.attrs.token).slice(1);
    const label = reference.context + ' · ' + title;
    return (
      <NodeViewWrapper
        as="span"
        className={styles.reference}
        contentEditable={false}
        data-work-mention
      >
        <button
          type="button"
          onClick={reference.open}
          aria-label={t('viewReference', { label })}
          title={label}
        >
          <Icon
            name="rail-work"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <span>{title}</span>
        </button>
        <button
          type="button"
          aria-label={t('removeReference', { label })}
          onClick={() => {
            const from = getPos();
            if (typeof from === 'number')
              editor
                .chain()
                .deleteRange({ from, to: from + node.nodeSize })
                .focus()
                .run();
          }}
        >
          <Icon name="chat-close" width="12" height="12" />
        </button>
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper
      as="span"
      className={`composer-command-token${selected ? ' is-selected' : ''}`}
      style={mention ? { maxWidth: '100%', overflowWrap: 'anywhere' } : { whiteSpace: 'nowrap' }}
      contentEditable={false}
      data-command={command?.id}
      data-work-mention={mention || undefined}
      title={node.attrs.token}
      aria-label={command ? `${command.label} (${node.attrs.token})` : node.attrs.token}
    >
      {command && <ComposerMenuIcon kind={command.id} />}
      <span>{command?.label || node.attrs.token}</span>
    </NodeViewWrapper>
  );
}

const ComposerCommandNode = Node.create<{
  workReference?: WorkReferencePresentation;
  feedback?: () => boolean;
  computerUse?: boolean;
}>({
  name: nodeName,
  addOptions: () => ({}),
  group: 'inline',
  inline: true,
  atom: true,
  marks: '',
  addAttributes: () => ({ id: { default: '' }, token: { default: '' }, href: { default: '' } }),
  renderHTML: ({ node }) => ['span', { 'data-composer-command': node.attrs.id }, node.attrs.token],
  renderText: ({ node }) => node.attrs.token,
  renderMarkdown: (node) =>
    node.attrs?.href
      ? workMentionMarkdown(node.attrs.token, node.attrs.href)
      : node.attrs?.token || '',
  addNodeView: () => ReactNodeViewRenderer(CommandLabel),
  addKeyboardShortcuts() {
    const remove = (direction: 'before' | 'after') => {
      const { selection } = this.editor.state;
      if (!selection.empty) return false;
      const node = direction === 'before' ? selection.$from.nodeBefore : selection.$from.nodeAfter;
      if (node?.type.name !== nodeName) return false;
      const from = selection.from - (direction === 'before' ? node.nodeSize : 0);
      return this.editor.commands.deleteRange({ from, to: from + node.nodeSize });
    };
    const collapseAll = (end: boolean) => {
      const { state, view } = this.editor;
      if (!(state.selection instanceof AllSelection)) return false;
      view.dispatch(
        state.tr.setSelection(end ? Selection.atEnd(state.doc) : Selection.atStart(state.doc)),
      );
      return true;
    };
    return {
      Backspace: () => remove('before'),
      Delete: () => remove('after'),
      ArrowLeft: () => collapseAll(false),
      ArrowRight: () => collapseAll(true),
    };
  },
  onCreate() {
    const tr = normalizeCommands(
      this.editor.state,
      !!this.options.feedback?.(),
      !!this.options.computerUse,
    );
    if (tr) this.editor.view.dispatch(tr);
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (transactions, _oldState, state) =>
          transactions.some((tr) => tr.docChanged)
            ? normalizeCommands(state, !!this.options.feedback?.(), !!this.options.computerUse)
            : null,
      }),
    ];
  },
});

export const composerEditorExtensions = (
  workReference: WorkReferencePresentation,
  feedback: () => boolean,
  computerUse: boolean,
) => [ComposerCommandNode.configure({ workReference, feedback, computerUse })];
