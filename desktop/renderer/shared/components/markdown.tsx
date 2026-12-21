import { ChatOverlayRoot } from './chat-host';
import { useLocale } from '../hooks/use-locale';
import { memo, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { marked, type Token, type Tokens } from 'marked';
import { beingFileBlocks } from '../../../shared/files/being';
import { t } from '../locales/common';
import { StreamingMarkdown } from '../lib/streaming-markdown';
import { detectStructuredText, hasStructuredTextSuffix } from '../lib/structured-text';
import { BeingFilesMessage } from './being-files';
import { LocalFileAction } from './local-file-link';
import { MessageCaptionSlot } from './message-action-slot';
import { MarkdownReferences, MarkdownReferenceScope } from './markdown-references';
import { renderMarkdown, type MarkdownProps, type CachedBlock } from './markdown/render';

export { CodeClipboard } from './clipboard';
export { WorkTaskTitles } from './markdown/links';
export { HighlightedCode } from './markdown/highlight';
export { markdownText, safeLink, isImageOnlyMarkdown } from './markdown/text';

// Older task notifications can teach the Being to repeat the former product name.
function subagentDisplayName(text: string) {
  return text.replace(
    /(?:内置[ \t]*Pi\b(?:[ \t]*(?:subagent\b|子代理|子任务))?|\bPi[ \t]+(?:subagent\b|子代理|子任务))(?:[ \t]+(?=[\u3400-\u9fff]))?/gi,
    (name) => (/子任务\s*$/.test(name) ? t('builtInSubagentTask') : t('builtInSubagent')),
  );
}

/** The message presentation is shared by Being conversations, Work and its result inbox. */
export const ChatMessageMarkdown = memo(function ChatMessageMarkdown({
  className,
  sent,
  ...props
}: Omit<MarkdownProps, 'chat' | 'message'> & { sent?: boolean }) {
  const body = className ? `chat-message-body ${className}` : 'chat-message-body';
  if (sent && (detectStructuredText(props.content) || hasStructuredTextSuffix(props.content))) {
    return (
      <div className={body}>
        {props.leadingContent}
        {props.content}
      </div>
    );
  }
  return (
    <Markdown
      renderText={sent ? undefined : subagentDisplayName}
      {...props}
      chat
      message
      className={body}
    />
  );
});

/** File receipts replace their complete JSON range while surrounding prose stays Markdown. */
export const Markdown = memo(function Markdown(props: MarkdownProps) {
  useLocale();

  const inline = !!useContext(ChatOverlayRoot) && !props.streaming;
  const blocks = useMemo(() => {
    const parsed = beingFileBlocks(props.content);
    if (!inline) return parsed;
    const rest: typeof parsed = [];
    const files = parsed.flatMap((block) => {
      if (block.kind === 'files' && block.receipt.files) return block.receipt.files;
      if (block.text.trim()) rest.push(block);
      return [];
    });
    if (files.length) rest.unshift({ kind: 'files', start: -1, text: '', receipt: { files } });
    return rest;
  }, [props.content, inline]);
  if (!blocks.length) return <MarkdownText {...props} />;
  const firstText = blocks.findIndex((b) => b.kind === 'text');
  const filesOnly =
    !props.streaming &&
    blocks.every((block) => (block.kind === 'files' ? !!block.receipt.files : !block.text.trim()));
  return (
    <MarkdownReferenceScope text={props.content}>
      <div
        className={props.className ?? 'reading-text'}
        data-inline-delivery={inline || undefined}
        data-delivered-files-only={filesOnly || undefined}
      >
        {blocks.map((block, index) =>
          block.kind === 'files' ? (
            <BeingFilesMessage
              key={block.start}
              receipt={block.receipt}
              streaming={props.streaming ?? false}
              source={block.text}
            />
          ) : (
            <MarkdownText
              {...props}
              key={block.start}
              content={block.text}
              className={inline ? 'delivered-copy' : ''}
              withinFileReceipt
              leadingContent={index === firstText ? props.leadingContent : undefined}
            />
          ),
        )}
      </div>
    </MarkdownReferenceScope>
  );
});

type MarkdownTextProps = MarkdownProps & { withinFileReceipt?: boolean };

// Incoming packets change the target. Only the revealed prefix needs to reach
// the parser, including on the first render of a large packet.
function MarkdownText(props: MarkdownTextProps) {
  const { content: source, streaming: receiving = false, chat, previewMarkdownCode = true } = props;
  // Static rendering has no paint loop and must include the full source.
  const [content, setContent] = useState(() =>
    typeof window !== 'undefined' && chat && receiving && previewMarkdownCode ? '' : source,
  );
  const reveal = useRef({
    source: '',
    text: '',
    position: 0,
    receiving: false,
    frame: null as number | null,
    previous: 0,
    speed: 0,
  });
  useLayoutEffect(() => {
    const progress = reveal.current;
    return () => {
      if (progress.frame !== null) cancelAnimationFrame(progress.frame);
      progress.frame = null;
    };
  }, []);
  useLayoutEffect(() => {
    const progress = reveal.current;
    const animate =
      chat &&
      previewMarkdownCode &&
      (receiving || progress.receiving) &&
      source.startsWith(progress.source) &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    progress.source = source;
    progress.receiving = receiving;
    if (!animate) {
      if (progress.frame !== null) cancelAnimationFrame(progress.frame);
      progress.frame = null;
      progress.text = source;
      progress.position = source.length;
      setContent(source);
      return;
    }
    if (!progress.text && source) {
      progress.position = source.codePointAt(0)! > 0xffff ? 2 : 1;
      progress.text = source.slice(0, progress.position);
      setContent(progress.text);
    }
    if (progress.text === source) return;
    // Keep one clock across rAF deliveries. Replacing the pending callback on
    // every packet would discard the time since the previous paint.
    progress.speed = Math.max(0.06, (source.length - progress.position) / 240);
    if (progress.frame !== null) return;
    progress.previous = performance.now();
    progress.frame = requestAnimationFrame(tick);
    function tick(now: number) {
      const { source, previous, speed } = progress;
      progress.position = Math.min(
        source.length,
        progress.position + Math.max(0, now - previous) * speed,
      );
      progress.previous = Math.max(previous, now);
      let end = Math.floor(progress.position);
      const last = source.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff && end < source.length) end--;
      if (end !== progress.text.length) {
        progress.text = source.slice(0, end);
        setContent(progress.text);
      }
      progress.frame = end < source.length ? requestAnimationFrame(tick) : null;
    }
  }, [source, receiving, chat, previewMarkdownCode]);
  return <MarkdownBody {...props} content={content} streaming={receiving || content !== source} />;
}

/** Markdown tokens become React elements. Raw HTML has no execution/rendering path. */
const MarkdownBody = memo(function MarkdownBody({
  content,
  className = 'reading-text',
  onPlace,
  chat = false,
  message = false,
  richCode = chat,
  renderText,
  leadingContent,
  renderLocalImage,
  fileLinks,
  inlineFileLinks,
  previewMarkdownCode = true,
  intelligentUI = false,
  streaming = false,
  withinFileReceipt = false,
}: MarkdownTextProps) {
  const language = useLocale();

  const captionSlot = useContext(MessageCaptionSlot);
  const previewLocalFile = useContext(LocalFileAction);
  const references = useContext(MarkdownReferences);
  const lex = useMemo(
    () => (source: string) => {
      const lexer = new marked.Lexer({ gfm: true, breaks: chat });
      lexer.tokens.links = { ...references };
      return lexer.lex(source);
    },
    [chat, references],
  );
  const parser = useMemo(() => (streaming ? new StreamingMarkdown(lex) : null), [lex, streaming]);
  const tokens = useMemo(() => {
    const language = richCode && detectStructuredText(content);
    if (language)
      return [{ type: 'code', raw: content, text: content, lang: language } as Tokens.Code];
    if (parser) return parser.update(content);
    return lex(content);
  }, [content, richCode, parser, lex]);
  const messageLayout = chat && (withinFileReceipt || message);
  // Reuse frozen blocks across streaming updates only while their rendering options match.
  const options = useMemo(
    () => ({
      language,
      onPlace,
      renderText,
      renderLocalImage,
      fileLinks,
      inlineFileLinks,
      leadingContent,
      chat,
      messageLayout,
      richCode,
      previewMarkdownCode,
      intelligentUI,
      streaming,
      previewLocalFile,
      renderPreview: (text: string, receiving: boolean) => (
        // Markdown samples in a preview stay as source to avoid nested previews.
        <ChatMessageMarkdown
          content={text}
          streaming={receiving}
          className="markdown-preview"
          previewMarkdownCode={false}
        />
      ),
      blockCache: new WeakMap<Token, CachedBlock>(),
    }),
    [
      language,
      onPlace,
      renderText,
      renderLocalImage,
      fileLinks,
      inlineFileLinks,
      leadingContent,
      chat,
      messageLayout,
      richCode,
      previewMarkdownCode,
      intelligentUI,
      streaming,
      previewLocalFile,
    ],
  );
  return renderMarkdown(tokens, className, captionSlot, options);
});
