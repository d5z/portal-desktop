import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from '../../locales/common';
import { detectStructuredText, formatJSON } from '../../lib/structured-text';
import { Icon } from '../../icons/icon';
import { CodeClipboard } from '../clipboard';
import { ChatActionTooltip } from '../chat-action-tooltip';
import { CopyFeedbackIcon } from '../copy-feedback';
import { SegmentedTabs } from '../segmented-tabs';
import codeStyles from '../markdown-code-copy.module.scss';
import { HighlightedCode } from './highlight';

export function MarkdownCodeBlock({
  text,
  language,
  streaming,
  children,
}: {
  text: string;
  language: string;
  streaming: boolean;
  children: ReactNode;
}) {
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const panelId = useId();
  return (
    <div className="code-block markdown-code-block">
      <div className="code-lang markdown-code-toolbar">
        <span>{language}</span>
        <div className="markdown-code-modes">
          <SegmentedTabs
            label={t('markdownView')}
            value={mode}
            onChange={setMode}
            options={[
              {
                value: 'preview',
                label: t('preview'),
                id: `${panelId}-preview`,
                controls: panelId,
              },
              { value: 'source', label: t('source'), id: `${panelId}-source`, controls: panelId },
            ]}
          />
          <CopyCode text={text} />
        </div>
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${mode}`}>
        {mode === 'preview' ? (
          children
        ) : (
          <pre tabIndex={0} aria-label={t('markdownSource')}>
            <code className={`hljs lang-${language}`}>
              {streaming ? text : <HighlightedCode text={text} language={language} />}
            </code>
          </pre>
        )}
      </div>
    </div>
  );
}

function CopyCode({ text }: { text: string }) {
  const copy = useContext(CodeClipboard);
  const [result, setResult] = useState<'copied' | 'failed'>();
  const status =
    result === 'copied'
      ? t('copied')
      : result === 'failed'
        ? t('copyFailedTryAgain')
        : t('copyCode');
  const copying = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const failed = result === 'failed';
  return (
    <ChatActionTooltip content={status} disabled={result === 'copied'}>
      <button
        type="button"
        className={codeStyles.copy}
        data-failed={failed || undefined}
        aria-label={status}
        onClick={async () => {
          if (copying.current) return;
          copying.current = true;
          clearTimeout(timer.current);
          try {
            await copy(text);
            setResult('copied');
          } catch {
            setResult('failed');
          } finally {
            copying.current = false;
          }
          timer.current = setTimeout(() => setResult(undefined), 2000);
        }}
      >
        <CopyFeedbackIcon copied={result === 'copied'}>
          <Icon
            name={failed ? 'chat-retry' : result === 'copied' ? 'chat-check' : 'chat-copy'}
            width="16"
            height="16"
            stroke="currentColor"
            fill="none"
          />
        </CopyFeedbackIcon>
        <span className={codeStyles.feedback} role="status">
          {result ? status : ''}
        </span>
      </button>
    </ChatActionTooltip>
  );
}

export function ChatCodeBlock({
  text,
  language,
  streaming,
}: {
  text: string;
  language: string;
  streaming: boolean;
}) {
  const inferred = useMemo(
    () => (!language ? detectStructuredText(text) : undefined),
    [text, language],
  );
  const lang = (language || inferred || 'text').toLowerCase();
  const json = ['json', 'jsonl', 'ndjson'].includes(lang);
  // Incomplete JSON is normal while streaming; don't parse/format it per delta.
  const formatted = useMemo(
    () => (!streaming && lang === 'json' ? formatJSON(text) : undefined),
    [text, lang, streaming],
  );
  const [pretty, setPretty] = useState(false);
  const display = pretty && formatted !== undefined ? formatted : text;
  return (
    <div className="code-block rich-code-block">
      <div className="code-lang markdown-code-toolbar">
        <span>
          {inferred ? t('automaticFormat', { format: inferred.toUpperCase() }) : language || 'text'}
        </span>
        <div className="markdown-code-modes" role="group" aria-label={t('codeDisplayOptions')}>
          {formatted !== undefined && (
            <button
              type="button"
              aria-pressed={pretty}
              onClick={() => setPretty((value) => !value)}
            >
              {pretty ? t('source') : t('format')}
            </button>
          )}
          <CopyCode text={display} />
        </div>
      </div>
      <pre tabIndex={0} aria-label={t('code')}>
        <code className={`hljs lang-${language || inferred || 'text'}`}>
          {streaming ? (
            display
          ) : (
            <HighlightedCode text={display} language={json ? 'json' : language || 'plaintext'} />
          )}
        </code>
      </pre>
    </div>
  );
}
