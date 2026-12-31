import { Fragment, type ContextType, type ReactNode } from 'react';
import type { Token, Tokens } from 'marked';
import { remoteImageURL } from '../../../../shared/files/images';
import { localFileReference } from '../../../../shared/files/local';
import { t } from '../../locales/common';
import { workTaskReferences, type PlaceTarget, type PlaceView } from '../../lib/navigation';
import { IntelligentUI } from '../../intelligent-ui/view';
import { MessageCaptionAnchor, type MessageCaptionSlot } from '../message-action-slot';
import { MessageImageGroup } from '../message-image-group';
import { RemoteImage, RemoteImageGroup } from '../remote-image';
import { createMarkdownLinks } from './links';
import { ChatCodeBlock, MarkdownCodeBlock } from './code-block';
import { MarkdownTableScroll } from './table';
import {
  imageParagraph,
  joinEscapedIdentifiers,
  localImageLink,
  safeLink,
  unescapeText,
} from './text';

const markdownLanguages = new Set(['markdown', 'md', 'mkdown', 'mkd']);

export interface MarkdownProps {
  content: string;
  className?: string;
  onPlace?: (target: PlaceTarget) => void;
  chat?: boolean;
  message?: boolean;
  richCode?: boolean;
  renderText?: (text: string) => ReactNode;
  fileLinks?: ReadonlyMap<string, string>;
  inlineFileLinks?: boolean;
  renderLocalImage?: (path: string, alt: string) => ReactNode;
  leadingContent?: ReactNode;
  previewMarkdownCode?: boolean;
  intelligentUI?: boolean;
  streaming?: boolean;
}

export type Block = Token | Tokens.TableCell[];
export type CachedBlock = { before: string; after: PlaceView[]; node: ReactNode };

export function renderMarkdown(
  tokens: Token[],
  className: string,
  captionSlot: ContextType<typeof MessageCaptionSlot>,
  {
    onPlace,
    renderText,
    renderLocalImage,
    leadingContent,
    chat,
    messageLayout,
    richCode,
    previewMarkdownCode,
    renderPreview,
    intelligentUI,
    streaming,
    previewLocalFile,
    fileLinks,
    inlineFileLinks,
    blockCache,
  }: Omit<MarkdownProps, 'content'> & {
    messageLayout: boolean;
    renderPreview: (content: string, streaming: boolean) => ReactNode;
    streaming: boolean;
    previewLocalFile?: (reference: string) => void;
    blockCache: WeakMap<Block, CachedBlock>;
  },
) {
  const { linked, words, code, fileBlock, link } = createMarkdownLinks(tokens, {
    onPlace,
    renderText,
    previewLocalFile,
    fileLinks,
    inlineFileLinks,
    richCode,
  });
  const linkState = () => (onPlace ? [...linked].sort().join(',') : '');
  function restore(block: Block, before: string) {
    const cached = blockCache.get(block);
    if (cached?.before !== before) return;
    cached.after.forEach((view) => linked.add(view));
    return cached;
  }
  const firstContentToken = tokens.find((token) => token.type !== 'space');
  const captionToken =
    captionSlot && messageLayout && (captionSlot.mixedMedia || tokens.some(imageParagraph))
      ? tokens
          .filter(
            (token) =>
              token.type !== 'space' &&
              token.type !== 'def' &&
              token.type !== 'hr' &&
              !imageParagraph(token),
          )
          .at(-1)
      : undefined;
  function render(tokens: Token[], decorate = true, topLevel = false): ReactNode {
    const list = topLevel ? tokens : joinEscapedIdentifiers(tokens);
    let groupedThrough = -1;
    return list.flatMap((token, index) => {
      if (index <= groupedThrough) return [];
      const imageLink = previewLocalFile && renderLocalImage ? localImageLink(token) : undefined;
      if (imageLink && renderLocalImage) {
        const images = [imageLink];
        for (let next = index + 1; next < list.length; next++) {
          const separator = list[next];
          if (
            separator.type === 'br' ||
            (separator.type === 'text' && /^\s*·?\s*$/.test((separator as Tokens.Text).text))
          )
            next++;
          const image = localImageLink(list[next]);
          if (!image) break;
          images.push(image);
          groupedThrough = next;
        }
        return images.length === 1 ? (
          <Fragment key={index}>{renderLocalImage(imageLink.path, imageLink.name)}</Fragment>
        ) : (
          <span
            key={index}
            data-local-image-group
            role="group"
            aria-label={t('imageCount', { length: images.length })}
          >
            {images.map(({ path, name }, imageIndex) => (
              <Fragment key={imageIndex}>{renderLocalImage(path, name)}</Fragment>
            ))}
          </span>
        );
      }
      if (topLevel && messageLayout) {
        const group = imageParagraph(token);
        const previous = imageParagraph(list[index - (list[index - 1]?.type === 'space' ? 2 : 1)]);
        if (group && previous) return [];
        if (group) {
          for (let end = index + 1; end < list.length; end++) {
            const next = imageParagraph(list[end]);
            if (next) group.push(...next);
            else if (list[end].type !== 'space') break;
          }
          if (group.length > 1) {
            const grid = (
              <MessageImageGroup
                grid={group.every(({ src }) => remoteImageURL(src))}
                className="markdown-image-group"
              >
                {group.map(({ src, name, title }, imageIndex) => (
                  <RemoteImage
                    key={imageIndex}
                    src={src}
                    name={name}
                    title={title}
                    showUnavailable
                  />
                ))}
              </MessageImageGroup>
            );
            return (
              <Fragment key={index}>
                {token === firstContentToken && leadingContent && <p>{leadingContent}</p>}
                {group.every(({ src }) => remoteImageURL(src)) ? (
                  <RemoteImageGroup items={group}>{grid}</RemoteImageGroup>
                ) : (
                  grid
                )}
              </Fragment>
            );
          }
        }
      }
      const before = topLevel ? linkState() : '';
      const cached = topLevel && restore(token, before);
      if (cached) {
        return token === captionToken ? (
          <div key={index} className="markdown-caption">
            {cached.node}
            <MessageCaptionAnchor />
          </div>
        ) : (
          <Fragment key={index}>{cached.node}</Fragment>
        );
      }
      const inner = ['link', 'code', 'codespan', 'html', 'image'].includes(token.type)
        ? null
        : 'tokens' in token && Array.isArray(token.tokens)
          ? render(token.tokens, decorate)
          : words('text' in token ? String(token.text) : '', decorate);
      let node: ReactNode;
      switch (token.type) {
        case 'space':
          node = null;
          break;
        case 'paragraph':
          node = (
            <p
              className={
                topLevel && messageLayout && !leadingContent && imageParagraph(token)?.length === 1
                  ? 'markdown-image-only'
                  : undefined
              }
            >
              {token === firstContentToken && leadingContent}
              {inner}
            </p>
          );
          break;
        case 'text':
        case 'escape':
          node = inner;
          break;
        case 'strong':
          node = <strong>{inner}</strong>;
          break;
        case 'em':
          node = <em>{inner}</em>;
          break;
        case 'del':
          node = <del>{inner}</del>;
          break;
        case 'br':
          node = <br />;
          break;
        case 'hr':
          node = <hr />;
          break;
        case 'heading': {
          const Tag = `h${(token as Tokens.Heading).depth}` as
            'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
          node = <Tag>{inner}</Tag>;
          break;
        }
        case 'blockquote':
          node = <blockquote>{inner}</blockquote>;
          break;
        case 'codespan':
          node = <code>{code(unescapeText((token as Tokens.Codespan).text))}</code>;
          break;
        case 'code': {
          const block = token as Tokens.Code;
          const lang = (block.lang || '').split(/\s/)[0].replace(/[^a-z0-9_-]/gi, '');
          node =
            intelligentUI && lang.toLowerCase() === 'intelligent-ui' ? (
              <IntelligentUI source={block.text} streaming={streaming} />
            ) : richCode && previewMarkdownCode && markdownLanguages.has(lang.toLowerCase()) ? (
              <MarkdownCodeBlock text={block.text} language={lang} streaming={streaming}>
                {renderPreview(block.text, streaming)}
              </MarkdownCodeBlock>
            ) : richCode ? (
              <ChatCodeBlock text={block.text} language={lang} streaming={streaming} />
            ) : (
              <div className="code-block">
                {chat && lang && <div className="code-lang">{lang}</div>}
                <pre>
                  <code className={lang ? `hljs lang-${lang}` : undefined}>
                    {code(block.text, lang)}
                  </code>
                </pre>
              </div>
            );
          const file = chat && richCode && previewMarkdownCode && fileBlock(block, node, streaming);
          if (file) {
            node = file;
            break;
          }
          const taskIds = onPlace
            ? [...new Set(workTaskReferences(block.text).map((reference) => reference.id))]
            : [];
          if (taskIds.length && lang.toLowerCase() !== 'intelligent-ui')
            node = (
              <>
                {node}
                <div className="chat-work-references" data-markdown-copy="exclude">
                  {taskIds.map((id) => {
                    const open = id.startsWith('goal_')
                      ? t('openGoalInWork')
                      : t('openSessionInWork');
                    return (
                      <button
                        key={id}
                        type="button"
                        className="chat-place-link"
                        data-work-task={id}
                        title={open}
                        aria-label={`${open} ${id}`}
                        onClick={() => onPlace!({ view: 'work', id })}
                      >
                        {open} · {id}
                      </button>
                    );
                  })}
                </div>
              </>
            );
          break;
        }
        case 'link':
          node = link(token as Tokens.Link, render);
          break;
        case 'image': {
          const image = token as Tokens.Image;
          const source = unescapeText(image.href);
          const name = unescapeText(image.text);
          const href = safeLink(source);
          const local =
            chat && renderLocalImage && !href ? localFileReference(source, true) : undefined;
          node =
            chat && href ? (
              <RemoteImage
                showUnavailable
                src={href}
                name={name}
                title={image.title || undefined}
              />
            ) : local ? (
              renderLocalImage?.(local, name)
            ) : (
              image.text
            );
          break;
        }
        case 'list': {
          const list = token as Tokens.List;
          const items = list.items.map((item, i) => {
            const content = render(item.tokens, decorate);
            if (item.task && messageLayout)
              return (
                <li key={i} className="markdown-task">
                  <span
                    className="markdown-task-marker"
                    role="img"
                    aria-label={item.checked ? t('checked') : t('unchecked')}
                    data-checked={!!item.checked}
                  />
                  <div>{content}</div>
                </li>
              );

            return (
              <li key={i}>
                {item.task && <input type="checkbox" checked={!!item.checked} disabled readOnly />}
                {content}
              </li>
            );
          });
          node = list.ordered ? <ol start={list.start || 1}>{items}</ol> : <ul>{items}</ul>;
          break;
        }
        case 'table': {
          const table = token as Tokens.Table;
          const body = (
            <table>
              <thead>
                <tr>
                  {table.header.map((cell, i) => (
                    <th key={i} scope="col" style={{ textAlign: table.align[i] || undefined }}>
                      {render(cell.tokens, decorate)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, i) => {
                  const before = streaming ? linkState() : '';
                  const cached = streaming && restore(row, before);
                  if (cached) return cached.node;
                  const node = (
                    <tr key={i}>
                      {row.map((cell, j) => (
                        <td key={j} style={{ textAlign: table.align[j] || undefined }}>
                          {render(cell.tokens, decorate)}
                        </td>
                      ))}
                    </tr>
                  );
                  if (streaming) blockCache.set(row, { before, after: [...linked], node });
                  return node;
                })}
              </tbody>
            </table>
          );
          node = messageLayout ? (
            <MarkdownTableScroll text={table.raw.trim()}>{body}</MarkdownTableScroll>
          ) : (
            <div className="table-wrap">{body}</div>
          );
          break;
        }
        case 'html':
          node = chat ? token.raw : null;
          break;
        default:
          node = token.raw;
      }
      if (topLevel) blockCache.set(token, { before, after: [...linked], node });
      return token === captionToken ? (
        <div key={index} className="markdown-caption">
          {node}
          <MessageCaptionAnchor />
        </div>
      ) : (
        <Fragment key={index}>{node}</Fragment>
      );
    });
  }
  return (
    <div className={className}>
      {leadingContent && firstContentToken?.type !== 'paragraph' && <p>{leadingContent}</p>}
      {render(tokens, true, true)}
    </div>
  );
}
