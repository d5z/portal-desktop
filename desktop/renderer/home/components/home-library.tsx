import { localized, localeTag } from '../../../shared/i18n';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { isContextMenuShortcut, shortcutAria, shortcuts } from '../../shared/shortcuts';
import { homeConnectorResources } from '../../shared/services/home-connector-resources';
import { ConnectorResourceAction } from '../../shared/components/connector-workspace-file';
import { ConnectorWorkspaceImports } from '../../shared/components/connector-workspace-imports';
import { IconButton } from '../../shared/components/icon-button';
import { formatBytes } from '../../shared/lib/format-bytes';
import { Icon, type IconName } from '../../shared/icons/icon';
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useWorkspaceDeletion } from './use-workspace-deletion';
import type { HomeAPI, HomeState } from '../../../shared/home/api';
import { DropdownMenuMotion } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { useMenuDismiss } from '../../shared/hooks/use-menu-dismiss';
import { useModel } from '../../shared/hooks/use-model';
import { FileThumbnail } from '../../shared/components/file-thumbnail';
import fileStyles from '../../shared/components/file-thumbnail.module.scss';
import { FileTypeIcon } from '../../shared/components/file-type-icon';
import { WarmTooltipGroup } from '../../shared/components/react-bits/WarmTooltip';
import {
  shellTooltipAppearance,
  WarmTooltipAnchors,
} from '../../shared/components/warm-tooltip-anchors';
import { LocalFileAction } from '../../shared/components/local-file-link';
import { homeRecentFiles } from '../../shared/models/home-recent-files';
import { HomeLibrary } from '../models/home-library';
import styles from './home-library.module.scss';
import { HomeFilePanel } from './home-file-panel';

const viewModes = localized(
  () =>
    [
      ['grid', t('gridView'), 'lucide-layout-grid'],
      ['list', t('listView'), 'lucide-list'],
    ] as const,
);
const libraryTooltipAppearance = {
  ...shellTooltipAppearance,
  side: 'top' as const,
  gap: 6,
  radius: 8,
  font: 12,
  px: 10,
  py: 6,
};
const recentFileTime = {
  month: 'long',
  day: 'numeric',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;

type FileMenuAction = { label: string; icon: IconName; run: () => void };
type FileMenu = {
  name: string;
  opener: HTMLButtonElement;
  x: number;
  y: number;
  actions: FileMenuAction[];
};

function LibraryListIcon({ name, directory }: { name: string; directory?: boolean }) {
  const glyph = directory
    ? 'lucide-folder'
    : /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(name)
      ? 'chat-image'
      : 'chat-file';
  return (
    <span className={styles.listIcon}>
      <Icon name={glyph} width={20} height={20} />
    </span>
  );
}

type LibraryAPI = Pick<HomeAPI, 'state' | 'files' | 'connectorResources'> &
  Partial<Pick<HomeAPI, 'subscribe'>>;

export function BeingLibrary({
  api,
  onConnect,
  active = true,
}: {
  api?: LibraryAPI;
  onConnect: () => void;
  active?: boolean;
}) {
  const resources = useMemo(
    () => (api?.connectorResources ? homeConnectorResources(api.connectorResources) : undefined),
    [api?.connectorResources],
  );
  if (!api?.files) return <p className="being-empty">{t('updateTheDesktopAppToAccess')}</p>;
  return (
    <ConnectorResourceAction.Provider value={resources}>
      <Library api={api} active={active} onConnect={onConnect} />
    </ConnectorResourceAction.Provider>
  );
}
function Library({
  api,
  onConnect,
  active,
}: {
  api: LibraryAPI;
  onConnect: () => void;
  active: boolean;
}) {
  const [store] = useState(() => new HomeLibrary(api.files!));
  const model = useModel(store);
  const [home, setHome] = useState<HomeState>();
  const deletion = useWorkspaceDeletion(api, store, active, home);
  useEffect(() => {
    const changed = () => {
      if (active && store.loaded) void store.load();
    };
    window.addEventListener('beings:connector-workspace-changed', changed);
    return () => window.removeEventListener('beings:connector-workspace-changed', changed);
  }, [store, active]);
  const recent = useModel(homeRecentFiles);
  const openLocal = useContext(LocalFileAction);
  const [tab, setTab] = useState<'recent' | 'workspace'>('recent');
  const [view, setView] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem('beings:home-files-view') === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const reduce = useReducedMotion();
  const tileMotion = {
    layout: reduce ? (false as const) : ('position' as const),
    layoutDependency: view,
  };
  const list = view === 'list';
  const tabId = useId();
  const library = useRef<HTMLDivElement>(null);
  // A native modal makes everything outside it inert, including body portals.
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  useLayoutEffect(() => {
    setDialog(library.current?.closest('dialog') ?? null);
  }, []);
  const fileSearch = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<FileMenu>();
  const [workspaceQuery, setWorkspaceQuery] = useState('');
  const [recentQuery, setRecentQuery] = useState('');
  // Portaled surfaces must close when their retained tab is no longer visible.
  useEffect(() => {
    if (!active) {
      setMenu(undefined);
      store.closePreview();
    }
  }, [active, store]);
  useMenuDismiss(
    !!menu,
    menuRef,
    () => setMenu(undefined),
    (event) => {
      if (event.target !== menuRef.current) setMenu(undefined);
    },
  );
  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!menu || !node) return;
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - node.offsetWidth - 8));
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - node.offsetHeight - 8));
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
    node.querySelector('button')?.focus({ preventScroll: true });
  }, [menu]);
  const menuTrigger = (name: string, actions: (FileMenuAction | false)[]) => {
    const open = (event: MouseEvent<HTMLLIElement> | KeyboardEvent<HTMLLIElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const available = actions.filter((action) => action !== false);
      if (!available.length) return;
      const primary = event.currentTarget.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"]',
      )!;
      const pointer = 'clientX' in event && event.type !== 'click';
      const opener =
        !pointer && event.target instanceof Element
          ? (event.target.closest('button') ?? primary)
          : primary;
      const bounds = opener.getBoundingClientRect();
      setMenu({
        name,
        opener,
        actions: available,
        x: pointer ? event.clientX : bounds.left,
        y: pointer ? event.clientY : bounds.bottom,
      });
    };
    return {
      onContextMenu: open,
      onClick: (event: MouseEvent<HTMLLIElement>) => {
        if (event.target instanceof Element && event.target.closest('[data-workspace-menu]'))
          open(event);
      },
      onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => {
        if (isContextMenuShortcut(event.nativeEvent)) open(event);
      },
    };
  };
  useEffect(() => {
    let active = true,
      received = false;
    let identity: string | undefined;
    const receive = (state: Awaited<ReturnType<HomeAPI['state']>>) => {
      if (!active) return;
      homeRecentFiles.setIdentity(state);
      const next = JSON.stringify([
        state.contextVersion,
        state.lifecycle?.filesystem,
        state.canWriteFiles,
        state.authenticated,
        state.authenticating,
        state.username,
        state.binding,
      ]);
      if (identity === next) return;
      identity = next;
      setHome(state);
      setMenu(undefined);
      store.reset();
      setWorkspaceQuery('');
      setRecentQuery('');
      void store.load();
    };
    const stop = api.subscribe?.((state) => {
      received = true;
      receive(state);
    });
    void api
      .state()
      .then((state) => {
        if (!received) receive(state);
      })
      .catch(() => {
        if (active && !received) void store.load();
      });
    return () => {
      active = false;
      stop?.();
      store.reset();
    };
  }, [api, store]);
  const navigate = (path: string) => {
    setWorkspaceQuery('');
    void model.load(path);
  };
  const workspaceSearch = workspaceQuery.trim().toLocaleLowerCase();
  const recentSearch = recentQuery.trim().toLocaleLowerCase();
  const entries = workspaceSearch
    ? model.entries.filter((entry) => entry.name.toLocaleLowerCase().includes(workspaceSearch))
    : model.entries;
  const recentEntries = recentSearch
    ? recent.entries.filter((entry) => entry.name.toLocaleLowerCase().includes(recentSearch))
    : recent.entries;
  const parts = model.path ? model.path.split('/') : [];
  const workspaceReady = model.loaded && !model.loading;
  const countFolders = active && tab === 'workspace' && !list && workspaceReady;
  useEffect(() => {
    if (!countFolders || !library.current) return;
    // Home lists immediate children only. Wait for scrolling to settle and limit background reads.
    const visible = new Set<Element>();
    let timer: number;
    let running = 0;
    const drain = () => {
      for (const folder of visible) {
        if (running === 2) break;
        visible.delete(folder);
        observer.unobserve(folder);
        running++;
        void store.countFolder(folder.getAttribute('data-folder-path')!).finally(() => {
          running--;
          drain();
        });
      }
    };
    const observer = new IntersectionObserver((changes) => {
      for (const change of changes) {
        if (change.isIntersecting) visible.add(change.target);
        else visible.delete(change.target);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(drain, 200);
    });
    for (const folder of library.current.querySelectorAll<HTMLElement>('[data-folder-path]')) {
      if (!store.folderCounts.has(folder.dataset.folderPath!)) observer.observe(folder);
    }
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      visible.clear();
    };
  }, [countFolders, store, model.entries, workspaceSearch]);
  const fileFeedback = model.loading
    ? t('loadingWorkspace')
    : model.busy
      ? t('savingFile')
      : model.notice;
  const viewControls = (
    <SegmentedTabs
      choice
      className="being-view-modes"
      label={t('fileLayout')}
      value={view}
      options={viewModes().map(([value, label, icon]) => ({
        value,
        label: <Icon name={icon} />,
        ariaLabel: label,
        title: label,
      }))}
      onChange={(value) => {
        setView(value);
        try {
          localStorage.setItem('beings:home-files-view', value);
        } catch {
          /* Keep the current view. */
        }
      }}
    />
  );
  return (
    <WarmTooltipGroup delay={300} travel={0} tooltipClassName={styles.fileTooltip}>
      {deletion.dialog}
      <div ref={library} className={styles.library} data-warm-tooltip-scope>
        <div className={styles.toolbar}>
          <SegmentedTabs
            className={styles.tabs}
            label={t('libraryContents')}
            value={tab}
            onChange={(value) => {
              model.clearSaveNotice();
              setTab(value);
            }}
            options={(
              [
                ['recent', t('recent')],
                ['workspace', t('workspace')],
              ] as const
            ).map(([value, label]) => ({
              value,
              label,
              id: `${tabId}-${value}-tab`,
              controls: `${tabId}-${value}`,
            }))}
          />
          {tab === 'workspace' && (
            <IconButton
              className={styles.iconButton}
              label={t('refreshLibrary')}
              disabled={model.loading || model.busy}
              onClick={() => void model.load()}
            >
              <Icon name="lucide-refresh-cw" />
            </IconButton>
          )}
        </div>
        {tab === 'workspace' && (
          <nav className={styles.breadcrumbs} aria-label={t('workspacePath')}>
            {parts.length ? (
              <button type="button" onClick={() => navigate('')}>
                <Icon name="lucide-folder" />
                {t('workspace')}
              </button>
            ) : (
              <span className={styles.pathRoot} aria-current="location">
                <Icon name="lucide-folder" />
                {t('workspace')}
              </span>
            )}
            {parts.map((part, index) => (
              <span key={index}>
                <span aria-hidden="true">/</span>
                {index === parts.length - 1 ? (
                  <span className={styles.pathName} title={part} aria-current="location">
                    {part}
                  </span>
                ) : (
                  <button
                    type="button"
                    title={part}
                    onClick={() => navigate(parts.slice(0, index + 1).join('/'))}
                  >
                    <span className={styles.pathName}>{part}</span>
                  </button>
                )}
              </span>
            ))}
            {workspaceReady && (
              <span className={styles.count} role="status">
                {t(workspaceSearch ? 'matches' : 'items', { count: entries.length })}
              </span>
            )}
          </nav>
        )}
        <div className={styles.searchRow}>
          <label className={styles.searchField}>
            <Icon name="lucide-search" />
            <input
              ref={fileSearch}
              className={styles.search}
              type="search"
              aria-label={tab === 'recent' ? t('searchRecentFiles') : t('searchThisFolder')}
              placeholder={t('searchFiles')}
              value={tab === 'recent' ? recentQuery : workspaceQuery}
              onChange={(event) => {
                model.clearSaveNotice();
                (tab === 'recent' ? setRecentQuery : setWorkspaceQuery)(event.target.value);
              }}
            />
          </label>
          {viewControls}
        </div>
        <section
          role="tabpanel"
          id={`${tabId}-recent`}
          aria-labelledby={`${tabId}-recent-tab`}
          hidden={tab !== 'recent'}
        >
          {!recentEntries.length && (
            <EmptyResults
              title={recentSearch ? t('noMatchingFiles') : t('noRecentFiles')}
              description={recentSearch ? t('searchFilesHint') : t('recentFilesHint')}
              icon={recentSearch ? undefined : 'chat-file'}
              action={
                recentSearch
                  ? {
                      label: commonText('clearSearch'),
                      onClick: () => {
                        setRecentQuery('');
                        fileSearch.current?.focus();
                      },
                    }
                  : undefined
              }
            />
          )}
          <ul className={fileStyles.fileGrid} data-layout={view} aria-label={t('recentFiles')}>
            {recentEntries.map((entry) => (
              <motion.li
                {...tileMotion}
                className={styles.tile}
                key={`${entry.source}:${entry.path}`}
                {...menuTrigger(entry.name, [
                  entry.source === 'local'
                    ? !!openLocal && {
                        label: commonText('open'),
                        icon: 'chat-file',
                        run: () => openLocal(entry.path),
                      }
                    : !model.busy && {
                        label: commonText('preview'),
                        icon: 'chat-file',
                        run: () => void model.open(entry),
                      },
                  entry.source === 'cloud' &&
                    !model.busy && {
                      label: t('download'),
                      icon: 'chat-download',
                      run: () => void model.download(entry.path),
                    },
                  {
                    label: t('removeFromRecentFiles'),
                    icon: 'chat-close',
                    run: () => recent.remove(entry.path, entry.source),
                  },
                ])}
              >
                {list ? (
                  <LibraryListIcon name={entry.name} />
                ) : entry.source === 'cloud' ? (
                  <FileThumbnail
                    file={entry}
                    iconClassName={styles.fileTypeIcon}
                    source={active && tab === 'recent' ? api.files : undefined}
                    onOpen={model.busy ? undefined : () => void model.open(entry)}
                  />
                ) : (
                  <span className={fileStyles.thumbnail}>
                    <FileTypeIcon
                      path={entry.path}
                      className={styles.fileTypeIcon}
                      glyph="chat-file"
                    />
                  </span>
                )}
                <button
                  className={styles.tileButton}
                  type="button"
                  aria-haspopup="menu"
                  aria-keyshortcuts={shortcutAria(shortcuts().context.keys)}
                  disabled={entry.source === 'local' ? !openLocal : model.busy}
                  data-warm-tooltip={t('recentFile', {
                    name: entry.name,
                    value: new Date(entry.openedAt).toLocaleString(localeTag, recentFileTime),
                  })}
                  onClick={() => {
                    if (entry.source === 'local') openLocal?.(entry.path);
                    else void model.open(entry);
                  }}
                >
                  <span className={styles.fileName}>{entry.name}</span>
                  <span className={styles.fileSource}>
                    {entry.source === 'local' ? t('thisComputer') : t('cloudComputer')}
                  </span>
                </button>
                <IconButton
                  className={`${styles.iconButton} ${styles.tileAction} ${styles.removeRecent}`}
                  label={t('removeFromRecentFilesName', { name: entry.name })}
                  title=""
                  data-warm-tooltip={t('removeRecentEntry')}
                  onClick={() => recent.remove(entry.path, entry.source)}
                >
                  <Icon name="chat-close" />
                </IconButton>
              </motion.li>
            ))}
          </ul>
        </section>
        <section
          role="tabpanel"
          id={`${tabId}-workspace`}
          aria-labelledby={`${tabId}-workspace-tab`}
          hidden={tab !== 'workspace'}
        >
          <div className={styles.status} role="status">
            {fileFeedback && <span>{fileFeedback}</span>}
          </div>
          {deletion.feedback && (
            <p className={styles.feedback} role="status">
              {deletion.feedback}
            </p>
          )}
          {active && tab === 'workspace' && <ConnectorWorkspaceImports />}
          {model.error && (
            <div className={styles.feedback} role="alert">
              <p>{model.error}</p>
              <div>
                <button
                  type="button"
                  disabled={model.loading || model.busy}
                  onClick={() => void model.retry()}
                >
                  {model.failedDownload ? t('retryDownload') : commonText('retry')}
                </button>
                <button type="button" onClick={onConnect}>
                  {t('goToComputer')}
                </button>
              </div>
            </div>
          )}
          {workspaceReady && !model.error && !entries.length && (
            <EmptyResults
              title={workspaceSearch ? t('noMatchingFiles') : t('thisFolderIsEmpty')}
              description={
                workspaceSearch ? t('tryAnotherPartOfAFile') : t('filesGeneratedByBeingAppearHere')
              }
              icon={workspaceSearch ? undefined : 'lucide-folder'}
              action={
                workspaceSearch
                  ? {
                      label: commonText('clearSearch'),
                      onClick: () => {
                        setWorkspaceQuery('');
                        fileSearch.current?.focus();
                      },
                    }
                  : undefined
              }
            />
          )}
          <ul
            className={fileStyles.fileGrid}
            data-layout={view}
            aria-label={t('workspaceFiles')}
            aria-busy={model.loading}
          >
            {entries.map((entry) => (
              <motion.li
                {...tileMotion}
                className={`${styles.tile} ${entry.type === 'directory' ? styles.folderTile : ''}`}
                key={entry.path}
                {...menuTrigger(
                  entry.name,
                  model.busy
                    ? []
                    : entry.type === 'directory'
                      ? [
                          {
                            label: t('openFolder'),
                            icon: 'lucide-folder',
                            run: () => navigate(entry.path),
                          },
                          deletion.action(entry),
                        ]
                      : [
                          {
                            label: commonText('preview'),
                            icon: 'chat-file',
                            run: () => void model.open(entry),
                          },
                          {
                            label: t('download'),
                            icon: 'chat-download',
                            run: () => void model.download(entry.path),
                          },
                          deletion.action(entry),
                        ],
                )}
              >
                {api.connectorResources && home?.contextVersion && (
                  <IconButton
                    className={`${styles.iconButton} ${styles.tileAction} ${styles.workspaceMenu}`}
                    label={t('fileActions', { name: entry.name })}
                    data-workspace-menu=""
                    aria-haspopup="menu"
                    disabled={model.busy}
                  >
                    <Icon name="more" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  </IconButton>
                )}
                {entry.type === 'directory' ? (
                  <>
                    {list && <LibraryListIcon name={entry.name} directory />}
                    <button
                      className={styles.folderName}
                      type="button"
                      aria-haspopup="menu"
                      aria-keyshortcuts={shortcutAria(shortcuts().context.keys)}
                      aria-label={entry.name}
                      data-folder-path={entry.path}
                      disabled={model.busy}
                      onClick={() => navigate(entry.path)}
                    >
                      {!list && (
                        <span className={styles.folder} aria-hidden="true">
                          <span />
                        </span>
                      )}
                      <span
                        className={styles.fileName}
                        data-warm-tooltip={entry.name}
                        data-warm-tooltip-overflow=""
                      >
                        {entry.name}
                      </span>
                      {!list && (
                        <small className={styles.fileSize}>
                          {model.folderCounts.has(entry.path) &&
                            t('items', { count: model.folderCounts.get(entry.path)! })}
                        </small>
                      )}
                    </button>
                  </>
                ) : (
                  <>
                    {list ? (
                      <LibraryListIcon name={entry.name} />
                    ) : (
                      <FileThumbnail
                        file={entry}
                        iconClassName={styles.fileTypeIcon}
                        source={active && tab === 'workspace' ? api.files : undefined}
                        onOpen={model.busy ? undefined : () => void model.open(entry)}
                      />
                    )}
                    <button
                      className={styles.tileButton}
                      type="button"
                      aria-haspopup="menu"
                      aria-keyshortcuts={shortcutAria(shortcuts().context.keys)}
                      disabled={model.busy}
                      onClick={() => void model.open(entry)}
                    >
                      <span
                        className={styles.fileName}
                        data-warm-tooltip={entry.name}
                        data-warm-tooltip-overflow=""
                      >
                        {entry.name}
                      </span>
                      <small className={styles.fileSize}>{formatBytes(entry.size)}</small>
                    </button>
                    <IconButton
                      className={`${styles.iconButton} ${styles.tileAction}`}
                      label={t('downloadName', { name: entry.name })}
                      title=""
                      data-warm-tooltip={t('downloadFile')}
                      disabled={model.busy}
                      onClick={() => void model.download(entry.path)}
                    >
                      <Icon name="chat-download" />
                    </IconButton>
                  </>
                )}
              </motion.li>
            ))}
          </ul>
        </section>
        {createPortal(
          <AnimatePresence>
            {menu && active && (
              <DropdownMenuMotion
                ref={menuRef}
                className={styles.contextMenu}
                role="menu"
                aria-label={t('fileActions', { name: menu.name })}
                onContextMenu={(event) => event.preventDefault()}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' || event.key === 'Tab') {
                    event.preventDefault();
                    event.stopPropagation();
                    setMenu(undefined);
                    menu.opener.focus({ preventScroll: true });
                  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                    const items = Array.from(event.currentTarget.querySelectorAll('button'));
                    const index = items.indexOf(document.activeElement as HTMLButtonElement);
                    items[
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? items.length - 1
                          : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) %
                            items.length
                    ]?.focus({ preventScroll: true });
                  }
                }}
              >
                {menu.actions.map(({ label, icon, run }) => (
                  <button
                    key={label}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => {
                      setMenu(undefined);
                      menu.opener.focus({ preventScroll: true });
                      run();
                    }}
                  >
                    <Icon name={icon} />
                    <span>{label}</span>
                  </button>
                ))}
              </DropdownMenuMotion>
            )}
          </AnimatePresence>,
          dialog ?? document.body,
        )}
        {active && <HomeFilePanel store={store} dialog={dialog} />}
        {active && <WarmTooltipAnchors rootRef={library} appearance={libraryTooltipAppearance} />}
      </div>
    </WarmTooltipGroup>
  );
}
