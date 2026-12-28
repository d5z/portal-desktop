import { t } from '../locales/common';
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { Marked, type marked } from 'marked-editor';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { safeLink } from './markdown';
import { EditorState, Selection } from '@tiptap/pm/state';
import type { Extensions } from '@tiptap/core';
import { detectStructuredText, hasStructuredTextSuffix } from '../lib/structured-text';

export interface ComposerHandle {
  focus: (caret?: number) => void;
  appendText: (text: string) => void;
}

// Empty list items/headings still carry user-entered Markdown structure.
// Only the initial, empty paragraph should display the input placeholder.
function isBlankParagraph(editor: Editor): boolean {
  const doc = editor.state.doc;
  return (
    doc.childCount === 1 &&
    doc.firstChild?.type.name === 'paragraph' &&
    doc.firstChild.content.size === 0
  );
}

export function MarkdownEditor({
  value,
  onChange,
  onSourcePaste,
  inputRef,
  id,
  label,
  shortcuts,
  placeholder,
  disabled,
  suggestions,
  extensions = [],
}: {
  value: string;
  onChange: (value: string) => void;
  inputRef: RefObject<ComposerHandle | null>;
  onSourcePaste?: (value: string, caret: number) => void;
  id?: string;
  label?: string;
  shortcuts?: string;
  placeholder?: string;
  disabled?: boolean;
  suggestions?: { controls?: string; active?: string; autocomplete?: string };
  extensions?: Extensions;
}) {
  const latest = useRef(onChange);
  latest.current = onChange;
  const sourcePaste = useRef(onSourcePaste);
  sourcePaste.current = onSourcePaste;
  const lastValue = useRef(value);
  const wantsFocus = useRef(false);
  // Tiptap registers tokenizers that capture this editor's MarkdownManager.
  // Its option is typed as the callable singleton, but it only uses the instance API.
  const [markdown] = useState(() =>
    Markdown.configure({
      marked: new Marked() as unknown as typeof marked,
      markedOptions: { gfm: true, breaks: true },
    }),
  );
  const editor: Editor | null = useEditor({
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, isAllowedUri: (url) => Boolean(safeLink(url)) },
        underline: false,
        trailingNode: false,
      }),
      TableKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      markdown,
      ...extensions,
    ],
    content: value,
    contentType: 'markdown',
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        id: id || '',
        class: 'markdown-input',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label || t('enterText'),
        'data-placeholder': placeholder || '',
        spellcheck: 'false',
        'data-empty': String(!value),
      },
      handleDOMEvents: {
        beforeinput: (view, event) => {
          // The browser can emit a paragraph insertion while the IME is still composing.
          if (
            !view.composing ||
            (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak')
          )
            return false;
          event.preventDefault();
          return true;
        },
      },
      handlePaste: (view, event) => {
        if (event.clipboardData?.files.length) return false;
        const text = event.clipboardData?.getData('text/plain');
        if (!text || !editor) return false;
        event.preventDefault();
        const blank = isBlankParagraph(editor);
        const selection = view.dom.ownerDocument.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        // The edit menu can restore the DOM selection just before native paste.
        const { from, to } =
          range && view.dom.contains(range.commonAncestorContainer)
            ? {
                from: view.posAtDOM(range.startContainer, range.startOffset),
                to: view.posAtDOM(range.endContainer, range.endOffset),
              }
            : view.state.selection;
        const pasteSource = sourcePaste.current;
        if (
          pasteSource &&
          (detectStructuredText(text) || (blank && hasStructuredTextSuffix(text)))
        ) {
          if (blank) pasteSource(text, text.length);
          else {
            // Serialize the insertion position through the same Markdown writer
            // as the rest of the draft, without asking it to parse the JSON.
            let placeholder = 'JSONPASTE';
            const draft = editor.getMarkdown();
            while (draft.includes(placeholder)) placeholder += 'X';
            const doc = view.state.tr.replaceWith(
              from,
              to,
              view.state.schema.text(placeholder),
            ).doc;
            const source = editor.markdown!.serialize(doc.toJSON());
            pasteSource(
              source.replace(placeholder, () => text),
              source.indexOf(placeholder) + text.length,
            );
          }
          return true;
        }
        // Keep pasted Markdown source intact until the user edits it.
        if (blank) {
          lastValue.current = text;
          editor.commands.setContent(text, { contentType: 'markdown', emitUpdate: false });
          editor.view.dom.dataset.empty = String(isBlankParagraph(editor));
          latest.current(text);
        } else {
          const parsed = editor.markdown!.parse(text);
          // A single paragraph replaces the selection inline, as native paste does.
          // Inserting a whole Markdown document here splits the surrounding paragraph.
          const content = parsed.content;
          const insertion =
            content?.length === 1 && content[0].type === 'paragraph'
              ? content[0].content || []
              : content || [];
          editor.commands.insertContentAt({ from, to }, insertion);
        }
        return true;
      },
      handleKeyDown: (_view, event): boolean => {
        if (event.key === 'Enter' && event.shiftKey && !event.isComposing) {
          return editor?.commands.enter() || false;
        }
        return false;
      },
    },
    onCreate: ({ editor }) => {
      editor.view.dom.dataset.empty = String(isBlankParagraph(editor));
    },
    onUpdate: ({ editor }) => {
      editor.view.dom.dataset.empty = String(isBlankParagraph(editor));
      const source = editor.getMarkdown();
      lastValue.current = source;
      latest.current(source);
    },
  });
  useImperativeHandle(
    inputRef,
    () => ({
      focus: () => {
        wantsFocus.current = true;
        if (!editor) return;
        if (editor.view.hasFocus()) {
          // A queued focus on the next frame would take focus back from the next control.
          const { tr } = editor.state;
          const end = Selection.atEnd(tr.doc);
          if (!tr.selection.eq(end)) tr.setSelection(end);
          editor.view.dispatch(tr.scrollIntoView());
        } else editor.commands.focus('end');
      },
      appendText: (text: string) => {
        if (!editor || !text.trim()) return;
        // Explicit text nodes keep Markdown-looking selections literal and preserve undo history.
        const paragraphs = text
          .trim()
          .split(/\r?\n(?:[ \t]*\r?\n)+/)
          .map((block) => ({
            type: 'paragraph',
            content: block
              .split(/\r?\n/)
              .flatMap((line, index) => [
                ...(index ? [{ type: 'hardBreak' }] : []),
                ...(line ? [{ type: 'text', text: line }] : []),
              ]),
          }));
        const doc = editor.state.doc,
          last = doc.lastChild;
        // Reuse the empty input/trailing paragraph instead of surrounding the text
        // with empty blocks. Keep this one transaction so Undo restores the draft.
        const end = doc.content.size;
        const from =
          last?.type.name === 'paragraph' && last.content.size === 0 ? end - last.nodeSize : end;
        editor.commands.insertContentAt({ from, to: end }, paragraphs);
      },
    }),
    [editor],
  );
  useLayoutEffect(() => {
    if (!editor) return;
    // EditorContent adopts the view into the floating window after Tiptap creates it.
    editor.view.updateRoot();
    if (wantsFocus.current) editor.commands.focus('end', { scrollIntoView: false });
  }, [editor]);
  useLayoutEffect(() => {
    if (!editor || value === lastValue.current) return;
    lastValue.current = value;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
    editor.view.dom.dataset.empty = String(isBlankParagraph(editor));
    // External drafts start fresh undo history with the caret ready to append.
    const { doc, plugins } = editor.state;
    editor.view.updateState(EditorState.create({ doc, plugins, selection: Selection.atEnd(doc) }));
    // ProseMirror's history reset does not release Chromium's native undo steps.
    // Detach the editable root when the owner clears a submitted draft. Reuse
    // the same view, plugins and handlers. Local edits (including Delete) skip
    // this effect because onUpdate has already recorded lastValue.
    const { dom } = editor.view;
    if (!value && dom.parentNode) {
      const parent = dom.parentNode;
      const next = dom.nextSibling;
      const focused = dom.ownerDocument.activeElement === dom;
      dom.remove();
      parent.insertBefore(dom, next);
      if (focused) editor.view.focus();
    }
  }, [editor, value]);
  useLayoutEffect(() => {
    editor?.setEditable(!disabled, false);
  }, [editor, disabled]);
  const editorLabel = label || t('enterText');
  useLayoutEffect(() => {
    editor?.view.dom.setAttribute('aria-label', editorLabel);
    editor?.view.dom.setAttribute('data-placeholder', placeholder || '');
    if (shortcuts) editor?.view.dom.setAttribute('aria-keyshortcuts', shortcuts);
    else editor?.view.dom.removeAttribute('aria-keyshortcuts');
  }, [editor, editorLabel, placeholder, shortcuts]);
  useEffect(() => {
    if (!editor) return;
    for (const [attribute, value] of Object.entries({
      'aria-controls': suggestions?.controls,
      'aria-activedescendant': suggestions?.active,
      'aria-autocomplete': suggestions?.autocomplete,
    })) {
      if (value) editor.view.dom.setAttribute(attribute, value);
      else editor.view.dom.removeAttribute(attribute);
    }
  }, [editor, suggestions?.controls, suggestions?.active, suggestions?.autocomplete]);
  return <EditorContent editor={editor} className="markdown-input-host" />;
}
