import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Tokens, Token } from 'marked';
import { TOWN_ENABLED } from '../../../../shared/environment';
import { homeFileReference } from '../../../../shared/files/being';
import { workResultFileResource } from '../../../../shared/work/location';
import {
  isChecksumManifest,
  localDirectoryReference,
  looksLikeLocalFile,
  previewFileReference,
  resolveLocalFilePath,
} from '../../../../shared/files/local';
import type { WorkFileReference } from '../../../../shared/work/domain';
import {
  canOpenView,
  isTownLink,
  placeFromURL,
  placeNames,
  workTaskReferences,
  type PlaceTarget,
  type PlaceView,
} from '../../lib/navigation';
import { t } from '../../locales/common';
import { HomeFileLink } from '../being-files';
import { requestLocalPathAction } from '../../services/copy-local-file-path';
import type { SnapshotForSource } from '../local-file-context';
import { LocalFileDirectory, LocalFileLink } from '../local-file-link';
import { workFileTarget } from '../work-artifact-file';
import { HighlightedCode } from './highlight';
import { safeLink, unescapeText } from './text';

// Match only keys supplied by the delivery. Preserve leading parent references
// for reports nested below their sibling files.
export function deliveryLinkKey(reference: string) {
  const parts: string[] = [];
  const file = reference.replaceAll('\\', '/');
  for (const part of file.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  return (file.startsWith('/') ? '/' : '') + parts.join('/');
}

// Compare equivalent spellings without resolving '..' across a possible symlink.
function fileCardKey(path: string) {
  const file = /^[a-z]:[\\/]/i.test(path) ? path.replaceAll('\\', '/') : path;
  return file.replace(/\/\.(?=\/)/g, '');
}

export const WorkResultFiles = createContext<
  | {
      fileForLink: (path: string) => WorkFileReference | undefined;
      snapshotForSource: SnapshotForSource;
    }
  | undefined
>(undefined);

function MarkdownFileLink({
  path,
  ...props
}: {
  path: string;
  children: ReactNode;
  card?: boolean | 'inferred';
  inlineCode?: boolean;
}) {
  const files = useContext(WorkResultFiles);
  const directory = useContext(LocalFileDirectory);
  if (files) {
    const file = files.fileForLink(deliveryLinkKey(resolveLocalFilePath(path, directory)));
    if (file) return <LocalFileLink {...workFileTarget(file)} {...props} card={!!props.card} />;
  }
  // Only a delivery can identify a checksum manifest or an unfamiliar extensionless name.
  if (
    isChecksumManifest(path) ||
    (props.card === 'inferred' && !looksLikeLocalFile(path.split(/[\\/]/).at(-1)!))
  )
    return props.children;
  return <LocalFileLink path={path} snapshotForSource={files?.snapshotForSource} {...props} />;
}

export const WorkTaskTitles = createContext<(() => Promise<Record<string, string>>) | undefined>(
  undefined,
);

function DirectoryReference({
  reference,
  children,
  enabled,
}: {
  reference: string;
  children: ReactNode;
  enabled: boolean;
}) {
  const path = resolveLocalFilePath(reference, useContext(LocalFileDirectory));
  return (
    <DirectoryLink key={path} path={path} enabled={enabled}>
      {children}
    </DirectoryLink>
  );
}

function DirectoryLink({
  path,
  children,
  enabled,
}: {
  path: string;
  children: ReactNode;
  enabled: boolean;
}) {
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  if (
    !enabled ||
    unsupported ||
    typeof window === 'undefined' ||
    (window.parent === window && !window.beings?.openLocalDirectory)
  )
    return (
      <span>
        {children} · {t('directoryUnavailable')} <bdi>{path}</bdi>
      </span>
    );

  const open = async () => {
    setPending(true);
    setMessage('');
    try {
      const result = await requestLocalPathAction(path, 'beings:local-directory-open');
      if (!result) setUnsupported(true);
      else if (!result.ok)
        setMessage(
          result.reason === 'missing'
            ? t('directoryMissing')
            : result.reason === 'permission'
              ? t('fileRevealDenied')
              : t('unableToOpenContainingFolderTry'),
        );
    } catch {
      setMessage(t('unableToOpenContainingFolderTry'));
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="chat-local-file-link"
        title={path}
        aria-disabled={pending}
        onClick={() => {
          if (!pending) void open();
        }}
      >
        {children}
      </button>
      <span role="status">
        {message && (
          <>
            {message} <bdi>{path}</bdi>
          </>
        )}
      </span>
    </>
  );
}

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
    fileLinks,
    inlineFileLinks,
    richCode,
  }: {
    onPlace?: (target: PlaceTarget) => void;
    renderText?: (text: string) => ReactNode;
    fileLinks?: ReadonlyMap<string, string>;
    inlineFileLinks?: boolean;
    previewLocalFile?: (reference: string) => void;
    richCode?: boolean;
  },
) {
  const linked = new Set<PlaceView>();
  // Frozen streaming blocks can skip link rendering. Count their links in source order too.
  const firstFileLinks = new Map<string, Token>();
  const showCards = previewLocalFile && !fileLinks && !inlineFileLinks;
  // Marked.walkTokens concatenates every callback result into a growing array.
  // Scan the same token tree in source order without copying the prefix on each visit.
  function scanLinks(tokens: Token[]) {
    for (const token of tokens) {
      if (token.type === 'link') {
        const { href } = token as Tokens.Link;
        if (onPlace) {
          const target = placeFromURL(href);
          if (target) linked.add(target.view);
        }
        if (showCards) {
          const path = previewFileReference(unescapeText(href), true);
          const key = path && fileCardKey(path);
          if (key && !firstFileLinks.has(key)) firstFileLinks.set(key, token);
        }
      }
      if (token.type === 'table') {
        const table = token as Tokens.Table;
        for (const row of [table.header, ...table.rows])
          for (const cell of row) scanLinks(cell.tokens);
      } else if (token.type === 'list') scanLinks((token as Tokens.List).items);
      else if ('tokens' in token && token.tokens) scanLinks(token.tokens);
    }
  }
  if (onPlace || showCards) scanLinks(tokens);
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
      if (!canOpenView(view) || linked.has(view)) continue;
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
  function snapshotLink(url: string | undefined, label: ReactNode) {
    if (!url || !previewLocalFile) return label;
    return (
      <button type="button" className="chat-local-file-link" onClick={() => previewLocalFile(url)}>
        {label}
      </button>
    );
  }
  function code(value: string, language?: string): ReactNode {
    if (!TOWN_ENABLED && !language && isTownLink(value.trim())) return value;
    const local =
      previewLocalFile && language === undefined ? previewFileReference(value) : undefined;
    const snapshot = local && fileLinks?.get(deliveryLinkKey(local));
    if (snapshot) return snapshotLink(snapshot, value);
    if (local && !fileLinks && (looksLikeLocalFile(local) || isChecksumManifest(local)))
      return (
        <MarkdownFileLink path={local} inlineCode>
          {value}
        </MarkdownFileLink>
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

  function fileBlock(block: Tokens.Code, source: ReactNode, streaming: boolean) {
    if (block.codeBlockStyle === 'indented' || !/^(?:text|txt|plaintext)?$/i.test(block.lang ?? ''))
      return;
    const text = block.text.trim();
    if (!/^(?:~?\/(?!\/)|[a-z]:[\\/]|file:\/\/(?:localhost)?\/)/i.test(text)) return;
    // An incomplete path or fence can already contain a full Work ID.
    if (streaming) return source;
    if (text.includes('\n')) return;
    const path = previewFileReference(block.text);
    if (
      !showCards ||
      !path ||
      /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/.test(text) ||
      !/\n {0,3}(?:`{3,}|~{3,})\s*$/.test(block.raw)
    )
      return source;
    const key = fileCardKey(path);
    if (firstFileLinks.has(key)) return source;
    firstFileLinks.set(key, block);
    // Spaces are legal in both filenames and commands. Let the host confirm the file.
    return (
      <MarkdownFileLink path={path} card="inferred">
        {source}
      </MarkdownFileLink>
    );
  }

  function link(link: Tokens.Link, render: (tokens: Token[], decorate: boolean) => ReactNode) {
    const destination = unescapeText(link.href);
    const directory = localDirectoryReference(destination, true);
    if (directory) {
      return (
        <DirectoryReference reference={directory} enabled={!!previewLocalFile && !fileLinks}>
          {render(link.tokens, false)}
        </DirectoryReference>
      );
    }
    if (!TOWN_ENABLED && isTownLink(destination)) return render(link.tokens, false);
    const place = placeFromURL(destination);
    const local = previewLocalFile && !place ? previewFileReference(destination, true) : undefined;
    // A snapshot has no live filesystem fallback, even for an empty manifest.
    if (local && fileLinks)
      return snapshotLink(fileLinks.get(deliveryLinkKey(local)), render(link.tokens, false));
    if (workResultFileResource(destination))
      return snapshotLink(destination, render(link.tokens, false));
    const href = safeLink(destination),
      target = onPlace ? place : null;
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
      <MarkdownFileLink path={local} card={firstFileLinks.get(fileCardKey(local)) === link}>
        {render(link.tokens, false)}
      </MarkdownFileLink>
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
  return { linked, words, code, fileBlock, link };
}
