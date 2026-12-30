import { TOWN_ENABLED } from '../../shared/environment';
import { clauseSeparator, localeRuntime, localeTag, subscribeLocale } from '../../shared/i18n';
import { t } from '../locales/plugins';
import { t as commonText } from '../shared/locales/common';
import { EmptyResults } from '../shared/components/empty-results';
import { SmallMenuDetails } from '../shared/components/small-menu-details';
import { WorkspaceDrawer, DrawerPresence } from '../shared/components/workspace-drawer';
import iconStyles from './icon.module.scss';
import { PluginIconEditor } from './icon';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { PluginWorkLocation } from '../../../plugins/sdk';
import { LocalFileAction } from '../shared/components/local-file-link';
import {
  PLUGIN_CAPABILITIES,
  pluginWorkAccessHeader,
  type PluginWorkRequestGrant,
  type DesktopPluginAPI,
  type PluginSession,
} from '../../shared/plugins/manifest';
import { PanelResizeHandle, usePanelWidth } from '../shared/components/panel-resize';
import { Dialog } from '../shared/components/dialog';
import { useModel } from '../shared/hooks/use-model';
import { errorText } from '../shared/models/store';
import type { PluginsModel } from './model';

type PluginSurfaceProps = { model: PluginsModel; theme: 'light' | 'dark'; contextKey: string };

export function Plugins({ model, theme, contextKey }: PluginSurfaceProps) {
  const plugins = useModel(model);
  const selected = plugins.selected?.placement === 'page' ? plugins.selected : undefined;
  const installed = plugins.library.plugins.find(
    (p) => p.enabled && p.manifest.id === selected?.id,
  );
  return (
    <section
      className="plugin-page view"
      aria-label={installed?.manifest.name || commonText('clientPlugins')}
    >
      {plugins.error && <p role="alert">{plugins.error}</p>}
      {selected && installed && plugins.api ? (
        <PluginFrame
          key={`${selected.id}:${selected.revision}:${installed.sha256}:${contextKey}`}
          api={plugins.api}
          model={plugins}
          id={selected.id}
          view={selected.view}
          command={selected.command}
          theme={theme}
          title={installed.manifest.name}
        />
      ) : (
        <button className="secondary" onClick={() => plugins.manage()}>
          {TOWN_ENABLED ? t('backToToolLibraryPlugins') : t('pluginSettings')}
        </button>
      )}
    </section>
  );
}

export function PluginSidebar({ model, theme, contextKey }: PluginSurfaceProps) {
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = usePanelWidth('plugin', 340);
  const plugins = useModel(model);
  const selected = plugins.selected?.placement === 'sidebar' ? plugins.selected : undefined;
  const installed = plugins.library.plugins.find(
    (p) => p.enabled && p.manifest.id === selected?.id,
  );
  return (
    <DrawerPresence open={!!(selected && installed && plugins.api)}>
      {selected && installed && plugins.api && (
        <WorkspaceDrawer
          ref={panel}
          style={{ width, flexBasis: width }}
          className="plugin-sidebar"
          aria-label={t('sidebarName', { name: installed.manifest.name })}
        >
          <PanelResizeHandle
            panel={panel}
            label={t('resizePluginSidebar')}
            width={width}
            onResize={setWidth}
            initial={340}
          />
          <header>
            <strong>{installed.manifest.name}</strong>
            <button className="text-button" onClick={() => plugins.closeSidebar()}>
              {t('closePluginSidebar')}
            </button>
          </header>
          <PluginFrame
            key={`${selected.id}:${selected.revision}:${installed.sha256}:${contextKey}`}
            api={plugins.api}
            model={plugins}
            id={selected.id}
            view={selected.view}
            slot={selected.slot}
            theme={theme}
            title={t('sidebarName', { name: installed.manifest.name })}
          />
        </WorkspaceDrawer>
      )}
    </DrawerPresence>
  );
}

export function PluginCard({
  model,
  plugin,
  embedded = false,
  beforeOpen,
  update,
}: {
  update?: ReactNode;
  model: PluginsModel;
  embedded?: boolean;
  beforeOpen?: () => Promise<boolean>;
  plugin: import('../../shared/plugins/manifest').InstalledPlugin;
}) {
  const plugins = useModel(model);
  return (
    <article className="plugin-card">
      {!embedded && (
        <h3>
          {plugin.manifest.name} <span className="mini-tag">{t('pluginTag')}</span>
        </h3>
      )}
      <p>{plugin.manifest.description}</p>
      <p className="card-meta">
        {plugin.manifest.author} · v{plugin.manifest.version} ·{' '}
        {plugin.source.kind === 'grove'
          ? 'Grove'
          : plugin.source.kind === 'bundled'
            ? t('builtIn')
            : t('importedLocally')}{' '}
        · {plugin.enabled ? t('enabled') : t('disabled')}
      </p>
      <details className="plugin-permissions">
        <summary>{t('pluginPermissions')}</summary>
        <p className="field-help">
          {t('features', {
            permissions: [
              t('pagesThemes'),
              ...plugin.manifest.capabilities.map((c) => PLUGIN_CAPABILITIES[c]),
            ].join(clauseSeparator),
          })}
        </p>
      </details>
      <div className="plugin-actions">
        <div className="plugin-launch-actions">
          {plugin.manifest.contributes.views.map((view) => (
            <button
              key={view.id}
              disabled={!plugin.enabled || plugins.busy}
              className="secondary"
              onClick={async () => {
                if (!beforeOpen || (await beforeOpen())) plugins.open(plugin.manifest.id, view.id);
              }}
            >
              {view.id === plugin.manifest.contributes.settingsView
                ? t('pluginSettings')
                : view.title}
            </button>
          ))}
        </div>
        <details className="plugin-display-settings">
          <summary>{t('placementAndIcons')}</summary>
          <div className="plugin-view-list">
            <div className="plugin-view-heading">
              <span>{t('pageShortcut')}</span>
              <span>{t('placement')}</span>
            </div>
            {plugin.manifest.contributes.views.map((view) => (
              <div className="plugin-view-placement" key={view.id}>
                <div className={iconStyles.viewEntry}>
                  <span>{view.title}</span>
                  <PluginIconEditor
                    model={plugins}
                    id={plugin.manifest.id}
                    view={view.id}
                    title={view.title}
                    overridden={plugin.iconOverrides?.[view.id] !== undefined}
                  />
                </div>
                <select
                  aria-label={t('pagePlacement', { title: view.title })}
                  disabled={plugins.busy}
                  value={plugins.placement(plugin.manifest.id, view.id)}
                  onChange={(e) =>
                    void plugins.setPlacement(
                      plugin.manifest.id,
                      view.id,
                      e.target.value as import('../../shared/plugins/manifest').PluginPlacement,
                    )
                  }
                >
                  <option value="page">{t('defaultPage')}</option>
                  <option value="navigation">{t('leftNavigation')}</option>
                  <option value="window">{t('separateWindow')}</option>
                </select>
              </div>
            ))}
          </div>
          {plugin.manifest.contributes.slots?.some((slot) => slot.location === 'right-sidebar') && (
            <div className="plugin-view-list">
              <div className="plugin-view-heading">
                <span>{t('sidebarShortcut')}</span>
                <span>{t('showInTitleBar')}</span>
              </div>
              <p className="field-help">{t('sidebarVisibilityHelp')}</p>
              {plugin.manifest.contributes.slots
                .filter((slot) => slot.location === 'right-sidebar')
                .map((slot) => (
                  <div className="plugin-view-placement" key={slot.id}>
                    <button
                      className="secondary"
                      disabled={!plugin.enabled || plugins.busy}
                      onClick={async () => {
                        if (!beforeOpen || (await beforeOpen()))
                          plugins.openSlot(plugin.manifest.id, slot);
                      }}
                    >
                      {slot.title}
                    </button>
                    <input
                      type="checkbox"
                      aria-label={t('showTitleInTitleBar', { title: slot.title })}
                      disabled={plugins.busy}
                      checked={plugin.visibleSidebarSlots?.includes(slot.id) === true}
                      onChange={(event) =>
                        void plugins.setSidebarSlotVisible(
                          plugin.manifest.id,
                          slot.id,
                          event.target.checked,
                        )
                      }
                    />
                  </div>
                ))}
            </div>
          )}
        </details>
        <div className="plugin-management">
          <span>{t('managePlugins')}</span>
          <div>
            {update}
            <button
              className="secondary"
              disabled={plugins.busy}
              onClick={() =>
                void plugins.act(() => plugins.api!.setEnabled(plugin.manifest.id, !plugin.enabled))
              }
            >
              {plugin.enabled ? t('disable') : t('enable')}
            </button>
            <button
              className="secondary danger-action"
              disabled={plugins.busy}
              onClick={() => void plugins.act(() => plugins.api!.remove(plugin.manifest.id))}
            >
              {t('uninstall')}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

export function PluginCommands({ model }: { model: PluginsModel }) {
  const plugins = useModel(model),
    [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const commands = plugins.library.plugins
    .filter((p) => p.enabled)
    .flatMap((p) =>
      (p.manifest.contributes.commands || []).map((command) => ({
        ...command,
        plugin: p.manifest,
      })),
    );
  const term = query.trim().toLocaleLowerCase();
  const matches = commands
    .filter((command) =>
      `${command.plugin.name} ${command.title}`.toLocaleLowerCase().includes(term),
    )
    .map((command) => ({ ...command, key: `${command.plugin.id}:${command.id}` }));
  const active = matches.findIndex((command) => command.key === activeKey);
  useEffect(() => {
    if (!plugins.commandsOpen) {
      setQuery('');
      setActiveKey(undefined);
    }
  }, [plugins.commandsOpen]);
  return (
    <Dialog
      id="plugin-commands"
      data-ui-dialog-motion="none"
      open={plugins.commandsOpen}
      onClose={() => plugins.showCommands(false)}
      aria-label={t('pluginCommands')}
    >
      <h2>{t('pluginCommands')}</h2>
      <input
        ref={searchInput}
        autoFocus
        type="search"
        role="combobox"
        aria-label={t('searchPluginCommands')}
        placeholder={t('commandSearchPlaceholder')}
        aria-autocomplete="list"
        aria-expanded={plugins.commandsOpen && matches.length > 0}
        aria-controls="plugin-command-options"
        aria-activedescendant={active >= 0 ? `plugin-command-option-${active}` : undefined}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveKey(undefined);
        }}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.keyCode === 229 ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            !matches.length
          )
            return;
          if (event.key === 'Enter') {
            event.preventDefault();
            if (event.repeat) return;
            const command = matches[active < 0 ? 0 : active];
            plugins.open(command.plugin.id, command.view, command.id);
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const next =
              event.key === 'ArrowDown'
                ? Math.min(active + 1, matches.length - 1)
                : active < 0
                  ? matches.length - 1
                  : Math.max(active - 1, 0);
            setActiveKey(matches[next].key);
            list.current?.children.item(next)?.scrollIntoView({ block: 'nearest' });
          }
        }}
      />
      <div
        ref={list}
        id="plugin-command-options"
        className="plugin-command-list"
        role="listbox"
        aria-label={t('matchingPluginCommands')}
        hidden={!matches.length}
      >
        {matches.map((command, index) => (
          <button
            type="button"
            role="option"
            id={`plugin-command-option-${index}`}
            aria-selected={index === active}
            tabIndex={-1}
            key={command.key}
            onClick={() => plugins.open(command.plugin.id, command.view, command.id)}
          >
            <span>{command.title}</span>
            <small>{command.plugin.name}</small>
          </button>
        ))}
      </div>
      {!commands.length ? (
        <EmptyResults compact title={t('noPluginCommands')} description={t('emptyCommandsHelp')} />
      ) : (
        !matches.length && (
          <EmptyResults
            compact
            title={t('noMatchingCommands')}
            description={t('commandSearchHelp')}
            action={{
              label: commonText('clearSearch'),
              onClick: () => {
                setQuery('');
                setActiveKey(undefined);
                searchInput.current?.focus();
              },
            }}
          />
        )
      )}
      <button className="secondary" onClick={() => plugins.showCommands(false)}>
        {commonText('close')}
      </button>
    </Dialog>
  );
}

export function PluginSlots({ model }: { model: PluginsModel }) {
  const plugins = useModel(model),
    sides = plugins.slots('right-sidebar'),
    actions = plugins.slots('resource-actions');
  if (!sides.length && !actions.length) return null;
  return (
    <div className="plugin-slot-toolbar">
      {sides.map(({ plugin, slot }) => (
        <button
          className="text-button"
          key={`${plugin.id}:${slot.id}`}
          onClick={() => plugins.openSlot(plugin.id, slot)}
        >
          {slot.title}
        </button>
      ))}
      {actions.length > 0 && (
        <SmallMenuDetails
          className="plugin-resource-menu"
          summary={t('resourcePluginActions')}
          surfaceClassName="plugin-resource-actions"
          surfaceLabel={t('resourcePluginActions')}
        >
          <p>{plugins.context?.resource?.title}</p>
          {actions.map(({ plugin, slot }) => (
            <button
              className="secondary"
              key={`${plugin.id}:${slot.id}`}
              onClick={(event) => {
                event.currentTarget.closest('details')!.open = false;
                plugins.openSlot(plugin.id, slot);
              }}
            >
              {plugin.name} · {slot.title}
            </button>
          ))}
        </SmallMenuDetails>
      )}
    </div>
  );
}

export function PluginFrame({
  api,
  model,
  id,
  view,
  command,
  slot,
  theme,
  title,
  workLocation,
  onWorkFocus,
}: {
  api: Pick<DesktopPluginAPI, 'open' | 'close' | 'call' | 'onEvent'>;
  model: Pick<PluginsModel, 'prepareSession' | 'showCommands' | 'compose' | 'applyUI'> &
    Partial<Pick<PluginsModel, 'openWorkSource'>>;
  id: string;
  view: string;
  command?: string;
  slot?: string;
  theme: 'light' | 'dark';
  title: string;
  workLocation?: PluginWorkLocation;
  onWorkFocus?: (location: PluginWorkLocation) => void;
}) {
  const previewFile = useContext(LocalFileAction);
  const frame = useRef<HTMLIFrameElement>(null);
  const [session, setSession] = useState<PluginSession>();
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const currentTheme = useRef(theme);
  currentTheme.current = theme;
  const send = (value: unknown) => frame.current?.contentWindow?.postMessage(value, '*');
  useEffect(() => {
    let active = true,
      opened: PluginSession | undefined;
    setSession(undefined);
    setError('');
    setReady(false);
    void model
      .prepareSession()
      .then(() => {
        if (!active) return undefined;
        return api.open(id, view, command, slot);
      })
      .then((value) => {
        if (!value) return;
        opened = value;
        if (active) setSession(value);
        else void api.close(value.token);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
      if (opened) void api.close(opened.token).catch(() => {});
    };
  }, [api, model, id, view, command, slot, revision]);
  useEffect(() => {
    if (!session) return;
    let active = true,
      inflight = 0;
    const updateLocale = () =>
      send({
        type: 'grove:locale',
        channel: session.token,
        lang: localeTag,
        fallbacks: localeRuntime.fallbacks(),
      });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setError(t('pluginTimeout'));
      void api.close(session.token);
    }, 15000);
    const receive = async (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null') return;
      const message = event.data;
      if (!message || message.channel !== session.token) return;
      if (message.type === 'grove:commands') {
        model.showCommands(true);
        return;
      }
      if (message.type === 'grove:error') {
        clearTimeout(timer);
        setError(
          typeof message.error === 'string'
            ? message.error.slice(0, 1000)
            : t('pluginFailedToLoad'),
        );
        void api.close(session.token);
        return;
      }
      const respond = (value: unknown) => {
        if (active) send(value);
      };
      if (message.type === 'grove:ready') {
        clearTimeout(timer);
        setReady(true);
        respond({ type: 'grove:theme', channel: session.token, theme: currentTheme.current });
        updateLocale();
        return;
      }
      if (
        message.type !== 'grove:request' ||
        !Number.isSafeInteger(message.id) ||
        message.id < 1 ||
        inflight >= 8
      )
        return;
      inflight++;
      try {
        const work = typeof message.method === 'string' && message.method.startsWith('work.');
        if (
          !work &&
          ![
            'agent.snapshot',
            'agent.mutate',
            'storage.load',
            'storage.save',
            'storage.patch',
            'town.query',
            'being.context',
            'being.history',
            'being.compose',
            'being.chat',
            'ui.notice',
            'ui.navigate',
            'ui.openExternal',
            'network.fetch',
            'workspace.context',
            'being.tasks.list',
            'events.subscribe',
            'events.unsubscribe',
          ].includes(message.method)
        )
          throw new Error(t('pluginActionUnavailable'));
        if (
          message.value !== undefined &&
          (JSON.stringify(message.value)?.length ?? Infinity) > 1024 * 1024
        )
          throw new Error(t('pluginDataExceeds1Mb'));
        const value = await api.call(session.token, message.method, message.value);
        if (!active) return;
        if (message.method === 'work.focus') {
          onWorkFocus?.(value as PluginWorkLocation);
          respond({ type: 'grove:response', channel: session.token, id: message.id });
          return;
        }
        if (work) {
          const { url, access, method, body } = value as PluginWorkRequestGrant;
          const response = await fetch(url, {
            method,
            body,
            headers: {
              [pluginWorkAccessHeader]: access,
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            signal: controller.signal,
          });
          const responseBody = await response.text();
          const contentType = response.headers.get('Content-Type');
          if (!active) return;
          const opensFile = message.method === 'work.deliveries.preview';
          const opensSource = message.method.endsWith('.openSource');
          if (response.ok && (opensFile || opensSource)) {
            const target = JSON.parse(responseBody);
            if (opensFile) {
              if (!previewFile) throw new Error(t('previewMainWindow'));
              previewFile(target.path);
            } else {
              if (!model.openWorkSource) throw new Error(t('sourceMainWindow'));
              await model.openWorkSource(target.sceneId, target.seq);
            }
          }
          respond({
            type: 'grove:response',
            channel: session.token,
            id: message.id,
            value: {
              status: response.status,
              contentType,
              body: response.ok && (opensFile || opensSource) ? 'null' : responseBody,
            },
          });
          return;
        }
        const result =
          message.method === 'being.compose'
            ? await model.compose(value as { text: string; sceneId: string })
            : value;
        respond({
          type: 'grove:response',
          channel: session.token,
          id: message.id,
          value: message.method.startsWith('ui.') ? undefined : result,
        });
        if (['ui.notice', 'ui.navigate'].includes(message.method))
          setTimeout(() => {
            if (active) model.applyUI(message.method, value);
          }, 0);
      } catch (e) {
        respond({
          type: 'grove:response',
          channel: session.token,
          id: message.id,
          error: errorText(e),
        });
      } finally {
        inflight--;
      }
    };
    window.addEventListener('message', receive);
    const stopLocale = subscribeLocale(updateLocale);
    const stop = api.onEvent?.((event) => {
      if (active && event.token === session.token)
        send({ type: 'grove:event', channel: session.token, event: event.type, data: event.data });
    });
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
      stopLocale();
      stop?.();
      window.removeEventListener('message', receive);
    };
  }, [api, session, model, onWorkFocus, previewFile]);
  useEffect(() => {
    if (session) send({ type: 'grove:theme', channel: session.token, theme });
  }, [session, theme]);
  useEffect(() => {
    if (session && ready && workLocation)
      send({ type: 'grove:work-location', channel: session.token, location: workLocation });
  }, [session, ready, workLocation]);
  return (
    <>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button className="secondary" onClick={() => setRevision((n) => n + 1)}>
            {commonText('retry')}
          </button>
        </p>
      ) : (
        <>
          {!ready && <p role="status">{t('loadingPlugin')}</p>}
          {session && (
            <iframe
              className="plugin-frame"
              ref={frame}
              src={session.url}
              title={title}
              sandbox="allow-scripts allow-downloads"
              referrerPolicy="no-referrer"
            />
          )}
        </>
      )}
    </>
  );
}
