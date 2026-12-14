import { t } from '../locales/common';
import styles from './rich-composer.module.scss';
import { appendChatText } from '../lib/message-time';
import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type TextareaHTMLAttributes,
  type KeyboardEventHandler,
  type CompositionEventHandler,
} from 'react';
import { HighlightedCode } from './markdown';
import { detectStructuredText, hasStructuredTextSuffix } from '../lib/structured-text';
import { MarkdownEditor, type ComposerHandle } from './markdown-editor';
import type { Extensions } from '@tiptap/core';
export type { ComposerHandle } from './markdown-editor';

type Format = 'auto' | 'markdown' | 'json' | 'plaintext';

export interface RichComposerProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value' | 'onChange' | 'onKeyDown' | 'onCompositionStart' | 'onCompositionEnd'
> {
  textareaRef: RefObject<ComposerHandle | null>;
  value: string;
  onChange: (value: string) => void;
  showFormatControls?: boolean;
  editorExtensions?: Extensions;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
  onCompositionStart?: CompositionEventHandler<HTMLElement>;
  onCompositionEnd?: CompositionEventHandler<HTMLElement>;
}

/** Markdown is an editable document; JSON and explicit source mode retain exact source. */
export function RichComposer({
  textareaRef,
  value,
  onChange,
  onKeyDown,
  onCompositionStart,
  onCompositionEnd,
  showFormatControls = false,
  editorExtensions,
  ...props
}: RichComposerProps) {
  const [format, setFormat] = useState<Format>('auto');
  const [source, setSource] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const sourceDraft = useRef<string | undefined>(undefined);
  const pasteCaret = useRef<number | undefined>(undefined);
  const inferred = useMemo(
    () =>
      detectStructuredText(value) ||
      (/^\s*[\[{]/.test(value) && !/^\s*\[[^\n]*\]\(/.test(value) ? 'json' : 'markdown'),
    [value],
  );
  const language = format === 'auto' ? inferred : format;
  const literal =
    !!value &&
    format === 'auto' &&
    (sourceDraft.current === value || hasStructuredTextSuffix(value));
  const rich = language === 'markdown' && !source && !literal;
  const change = (text: string) => {
    restoreFocus.current = Boolean(
      root.current?.contains(root.current.ownerDocument.activeElement),
    );
    sourceDraft.current = literal ? text : undefined;
    onChange(text);
  };
  useLayoutEffect(() => {
    if (restoreFocus.current || pasteCaret.current !== undefined)
      textareaRef.current?.focus(pasteCaret.current);
    restoreFocus.current = false;
    pasteCaret.current = undefined;
  }, [rich, textareaRef]);
  return (
    <div
      ref={root}
      className={styles.root}
      data-slot="rich-composer"
      data-code={language === 'json' || language === 'jsonl'}
      onKeyDownCapture={(event) => {
        if ((event.target as HTMLElement).closest('textarea, [contenteditable]'))
          onKeyDown?.(event);
      }}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
    >
      {showFormatControls && (
        <div className={styles.format} data-slot="composer-format">
          <select
            aria-label={t('inputFormat')}
            value={format}
            onChange={(event) => setFormat(event.target.value as Format)}
          >
            <option value="auto">
              {t('automaticFormat', {
                format: inferred === 'markdown' ? 'Markdown' : inferred.toUpperCase(),
              })}
            </option>
            <option value="markdown">Markdown</option>
            <option value="json">JSON</option>
            <option value="plaintext">{t('plainText')}</option>
          </select>
          {language === 'markdown' && (
            <button
              type="button"
              aria-pressed={source}
              onClick={() => setSource((value) => !value)}
            >
              {source ? t('formatted') : t('source')}
            </button>
          )}
        </div>
      )}
      {rich ? (
        <MarkdownEditor
          inputRef={textareaRef}
          id={props.id}
          label={props['aria-label']}
          shortcuts={props['aria-keyshortcuts']}
          placeholder={props.placeholder}
          value={value}
          onChange={change}
          onSourcePaste={
            format === 'auto'
              ? (text, caret) => {
                  sourceDraft.current = text;
                  pasteCaret.current = caret;
                  onChange(text);
                }
              : undefined
          }
          disabled={props.disabled}
          extensions={editorExtensions}
          suggestions={{
            controls: props['aria-controls'],
            active: props['aria-activedescendant'],
            autocomplete: props['aria-autocomplete'],
          }}
        />
      ) : (
        <SourceEditor
          {...props}
          inputRef={textareaRef}
          value={value}
          language={literal && language === 'markdown' ? 'plaintext' : language}
          onChange={change}
        />
      )}
    </div>
  );
}

function SourceEditor({
  inputRef,
  value,
  language,
  onChange,
  ...props
}: Omit<RichComposerProps, 'textareaRef'> & {
  inputRef: RefObject<ComposerHandle | null>;
  language: string;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(
    inputRef,
    () => ({
      focus: (caret) => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(caret ?? el.value.length, caret ?? el.value.length);
        }
      },
      appendText: (text) => onChange(appendChatText(textareaRef.current?.value || '', text)),
    }),
    [onChange],
  );
  const paint = useRef<HTMLPreElement>(null);
  const syncScroll = () => {
    if (paint.current && textareaRef.current) {
      paint.current.scrollTop = textareaRef.current.scrollTop;
      paint.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };
  const resize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const max =
      (parseFloat(style.lineHeight) || 24) * (matchMedia('(max-width: 640px)').matches ? 4 : 6) +
      (parseFloat(style.paddingTop) || 0) +
      (parseFloat(style.paddingBottom) || 0);
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, max) + 'px';
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
    syncScroll();
  }, []);
  useLayoutEffect(() => resize(), [resize, value, language]);
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width !== el.clientWidth) {
        width = el.clientWidth;
        resize();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [resize]);
  return (
    <div className={styles.editor} data-slot="composer-editor">
      <pre
        ref={paint}
        className={styles.highlight}
        data-slot="composer-highlight"
        aria-hidden="true"
      >
        <code>
          {value.length > 50000 ? (
            value
          ) : (
            <HighlightedCode text={value} language={language === 'jsonl' ? 'json' : language} />
          )}
          {'\n'}
        </code>
      </pre>
      <textarea
        {...props}
        ref={textareaRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        onScroll={(event) => {
          syncScroll();
          props.onScroll?.(event);
        }}
      />
    </div>
  );
}
