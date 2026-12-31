import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Marked, type marked } from 'marked-editor';
import { safeLink } from './text';

export function composerMarkdownOptions() {
  // Tiptap registers tokenizers that capture this editor's MarkdownManager.
  // Its option is typed as the callable singleton, but it only uses the instance API.
  return {
    marked: new Marked() as unknown as typeof marked,
    markedOptions: { gfm: true, breaks: true },
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, isAllowedUri: (url) => Boolean(safeLink(url)) },
        underline: false,
        trailingNode: false,
      }),
      TableKit,
      TaskList,
      TaskItem.configure({ nested: true }),
    ],
  };
}

let writer: MarkdownManager | undefined;
export function serializeComposerMarkdown(text: string) {
  writer ??= new MarkdownManager(composerMarkdownOptions());
  return writer.serialize(writer.parse(text));
}
