import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from 'react';
import { marked, type Tokens, type Token } from 'marked';
import { homeFileReference } from '../../../../shared/files/being';
import { localFileReference } from '../../../../shared/files/local';
import {
  placeFromURL,
  placeNames,
  workTaskReferences,
  type PlaceTarget,
  type PlaceView,
} from '../../lib/navigation';
import { t } from '../../locales/common';
import { HomeFileLink } from '../being-files';
import { LocalFileLink } from '../local-file-link';
import { HighlightedCode } from './highlight';
import { safeLink, unescapeText } from './text';

export const WorkTaskTitles = createContext<(() => Promise<Record<string, string>>) | undefined>(
  undefined,
);

function LegacyWorkTaskTitle({ id, fallback }: { id: string; fallback: ReactNode }) {
  const loadTitles = useContext(WorkTaskTitles);
  const [titles, setTitles] = useState<Record<string, string>>();
  useEffect(() => {
    let active = true;
    void loadTitles?.().then((result) => {
      if (active) setTitles(result);
    });
    return () => {
      active = false;
    };
  }, [loadTitles]);
  return titles?.[id] || fallback;
}

const terms: Record<string, PlaceView> = {
  镇公所公告: 'announcements',
  公告板: 'announcements',
  镇通讯录: 'contacts',
  镇民通讯录: 'contacts',
  通讯录: 'contacts',
  announcements: 'announcements',
  contacts: 'contacts',
  篝火: 'bonfire',
  围炉: 'firesides',
  私信: 'mail',
  邮局: 'mail',
  收件箱: 'mail',
  书架: 'embers',
  卷轴: 'scrolls',
  工具库: 'kits',
  本机连接: 'portal',
  种子花园: 'seeds',
  'seed garden': 'seeds',
  seeds: 'seeds',
  bonfire: 'bonfire',
  fireside: 'firesides',
  embers: 'embers',
  scrolls: 'scrolls',
  kit: 'kits',
  kits: 'kits',
  portal: 'portal',
};
const termPattern =
  /镇公所公告|公告板|镇民通讯录|镇通讯录|通讯录|篝火|围炉|私信|邮局|收件箱|书架|卷轴|工具库|本机连接|种子花园|\b(?:announcements|contacts|seed garden|seeds|bonfire|fireside|embers|scrolls|kits?|portal)\b/gi;

// Explicit links take precedence over automatic word links throughout the message.
export function createMarkdownLinks(
  tokens: Token[],
  {
    onPlace,
    renderText,
    previewLocalFile,
    richCode,
  }: {
    onPlace?: (target: PlaceTarget) => void;
    renderText?: (text: string) => ReactNode;
    previewLocalFile: boolean;
    richCode?: boolean;
  },
) {
  const linked = new Set<PlaceView>();
  if (onPlace)
    marked.walkTokens(tokens, (token) => {
      if (token.type !== 'link') return;
      const target = placeFromURL((token as Tokens.Link).href);
      if (target) linked.add(target.view);
    });
  function workWords(
    text: string,
    plain: (value: string) => ReactNode = (value) => value,
  ): ReactNode {
    if (!onPlace) return plain(text);
    const matches = workTaskReferences(text);
    if (!matches.length) return plain(text);
    let end = 0;
    return (
      <>
        {matches.map(({ id, index }) => {
          const before = text.slice(end, index);
          end = index + id.length;
          const open = id.startsWith('goal_') ? t('openGoalInWork') : t('openSessionInWork');
          return (
            <Fragment key={index}>
              {plain(before)}
              <button
                type="button"
                className="chat-place-link"
                data-work-task={id}
                title={open}
                aria-label={`${open} ${id}`}
                onClick={() => onPlace({ view: 'work', id })}
              >
                {id}
              </button>
            </Fragment>
          );
        })}
        {plain(text.slice(end))}
      </>
    );
  }
  function words(value: string, decorate: boolean): ReactNode {
    const text = unescapeText(value);
    const plain = (value: string) => (decorate ? workWords(value, renderText) : value);
    if (!onPlace || !decorate) return plain(text);
    const parts: ReactNode[] = [];
    let end = 0;
    for (const match of text.matchAll(termPattern)) {
      const view = terms[match[0].toLowerCase()];
      if (linked.has(view)) continue;
      linked.add(view);
      parts.push(plain(text.slice(end, match.index)));
      parts.push(
        <button
          key={match.index}
          type="button"
          className="chat-place-link"
          title={t('openValue', { value: placeNames()[view] })}
          aria-label={t('openValue', { value: placeNames()[view] })}
          onClick={() => onPlace({ view })}
        >
          {match[0]}
        </button>,
      );
      end = match.index + match[0].length;
    }
    return parts.length ? (
      <>
        {parts}
        {plain(text.slice(end))}
      </>
    ) : (
      plain(text)
    );
  }
  function code(value: string, language?: string): ReactNode {
    const local =
      previewLocalFile && language === undefined ? localFileReference(value) : undefined;
    if (local)
      return (
        <LocalFileLink path={local} inlineCode>
          {value}
        </LocalFileLink>
      );
    const href = safeLink(value.trim());
    return onPlace && href && /^https?:\/\/[^\s<>"'`]+$/i.test(value.trim()) ? (
      <a
        className="chat-code-link"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={t('openInBuiltInBrowser')}
      >
        {value}
      </a>
    ) : richCode && language !== undefined ? (
      <HighlightedCode text={value} language={language} />
    ) : language === undefined ? (
      workWords(value)
    ) : (
      value
    );
  }

  function link(link: Tokens.Link, render: (tokens: Token[], decorate: boolean) => ReactNode) {
    const destination = unescapeText(link.href);
    const href = safeLink(destination),
      target = onPlace ? placeFromURL(link.href) : null;
    const local = previewLocalFile ? localFileReference(destination, true) : undefined;
    const homeFile = homeFileReference(destination);
    return target?.view === 'work' ? (
      <button
        type="button"
        className="chat-place-link"
        data-work-task={target.id}
        title={
          target.id?.startsWith('goal_')
            ? t('openGoalInWork')
            : target.id?.startsWith('work_')
              ? t('openTaskInWork')
              : t('openWorkRecord')
        }
        onClick={() => onPlace!(target)}
      >
        {target.id &&
        ((/^(?:Work 任务|事项任务|Work task)$/.test(link.text) && target.id.startsWith('work_')) ||
          (/^(?:Work 目标|事项目标|Work goal)$/.test(link.text) &&
            target.id.startsWith('goal_'))) ? (
          <LegacyWorkTaskTitle
            id={target.id}
            fallback={target.id.startsWith('goal_') ? t('workGoal') : t('workTask')}
          />
        ) : (
          render(link.tokens, false)
        )}
      </button>
    ) : homeFile ? (
      <HomeFileLink path={homeFile.path}>{render(link.tokens, false)}</HomeFileLink>
    ) : local ? (
      <LocalFileLink path={local} card>
        {render(link.tokens, false)}
      </LocalFileLink>
    ) : (
      <a
        href={href}
        title={
          target
            ? t('openHere', {
                place: placeNames()[target.view],
                details: target.id ? t('details') : '',
              })
            : link.title || undefined
        }
        target="_blank"
        rel="noopener noreferrer"
        className={target ? 'chat-place-link' : undefined}
        onClick={(event) => {
          if (
            !target ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey ||
            window.getSelection()?.toString()
          )
            return;
          event.preventDefault();
          onPlace?.(target);
        }}
      >
        {render(link.tokens, false)}
      </a>
    );
  }
  return { linked, words, code, link };
}
