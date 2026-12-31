import { LegalLinks } from '../shared/components/legal-links';
import { TOWN_ENABLED } from '../../shared/environment';
import { StartupScreen } from '../shared/components/startup-screen';
import { HOME_BASE_URL } from '../../shared/home/api';
import { LetterArchive } from '../chat/components/letter-card';
import {
  HomeAccess,
  useHomeRefresh,
  useLetterPrompt,
  useSyncNotice,
} from '../shared/components/home-access';
import type { ToolApprovalView } from '../../shared/security';
import { useLocale } from '../shared/hooks/use-locale';
import { t } from '../locales/app';
import { locale } from '../../shared/i18n';
import { t as commonText } from '../shared/locales/common';
import { dispatchShortcuts, useKeyboard } from '../shared/shortcuts';
import { runGlobalShortcut } from './services/global-shortcuts';
import {
  WorkspaceDrawer,
  DrawerPresence,
  SidePanelContext,
} from '../shared/components/workspace-drawer';
import { HomeFileViewer } from '../home/components/home-file-viewer';
import { IconButton } from '../shared/components/icon-button';
import { Icon } from '../shared/icons/icon';
import { DesktopConfirmation } from './components/desktop-confirmation';
import { ComputerPreview } from './components/computer-preview';
import { Toast } from '../shared/components/toast';
import { DshPluginSurfaces } from '../plugins/dsh/page';
import { AttachmentFileViewer } from '../preview/components/attachment-file-viewer';
import { AttachmentImageViewer } from '../preview/components/attachment-image-viewer';
import { ChatApprovalSlot, ChatHostContext, ChatIdentity } from '../shared/components/chat-host';
import { FeishuChatHost } from '../connectors/components/feishu-chat-requests';
import { DesktopConversation } from '../chat/desktop-conversation';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useMemo, useState } from 'react';
import type { AppModel } from './models/app';
import { useModel } from '../shared/hooks/use-model';
import { presentColorScheme, renderedColorScheme } from '../shared/color-scheme';
import { defaultThemes, dialogueThemeKey } from '../../shared/theme';
import { applyDesktopTheme } from '../shared/desktop-theme';
import { createChatHost, useChatBridge } from './hooks/use-chat-bridge';
import { WorkspaceNavigation, BeingInfo } from './components/workspace-navigation';
import { useBeingStatus } from './components/being-orb';
import { PanelResizeHandle, usePanelWidth } from '../shared/components/panel-resize';
import { UIExamplesPlace } from './components/ui-examples-place';
import { FeedbackProvider } from './components/feedback-provider';
import { Topbar } from './components/topbar';
import { SceneRibbon, Companion } from './components/workspace';
import { Browser } from '../browser/page';
import { Portal } from '../portal/page';
import { TownAuth } from '../town/components/auth';
import { TownComposer } from '../town/components/composer';
import { KitInstall, KitDelete } from '../shared/components/kit-dialogs';
import { ChatSearch } from './components/search';
import { ClientSettings } from './components/settings';
import { SubagentModelSettings } from './components/model-settings';
import { SubagentTasks } from '../subagent/components/tasks';
import { Diagnostics } from './components/diagnostics';
import { WorkBlockerDialog } from '../work/components/blocker-dialog';
import { PermissionSettings, ToolApprovalDialog } from './components/permissions';
import { EditContextMenu } from '../shared/components/context-menu';
import { CodeClipboard } from '../shared/components/clipboard';
import { PlaceHeading } from './components/navigation';
import { Plugins, PluginCommands, PluginSlots, PluginSidebar, PluginFrame } from '../plugins/page';
import { isWorkProjectId, workGoalId, workItemId, workSessionId } from '../../shared/work/location';
import logo from '../../../resources/branding/logo.png';
import logoWhite from '../../../resources/branding/logo-white.png';

const Work = lazy(() => import('../work/page').then(({ Work }) => ({ default: Work })));
const Town = lazy(() => import('../town/page').then(({ Town }) => ({ default: Town })));

export function App({ model }: { model: AppModel }) {
  useLocale();

  const app = useModel(model),
    panel = useRef<HTMLDivElement>(null);
  const source = app.chatSource;
  const name = app.beingNameForCopy;
  const chatIdentity = useMemo(() => ({ name }), [name]);
  const [approval, setApproval] = useState<ToolApprovalView | null>(null);
  const [approvalSlot, setApprovalSlot] = useState<HTMLDivElement | null>(null);
  const sceneId = app.snapshot?.chatScene?.scene_id;
  const pending = approval?.conversation;
  const beingStatus = useBeingStatus(
    app.beingConnected && app.connection === 'online',
    !!pending &&
      pending.endpoint === app.snapshot?.settings.endpoint &&
      pending.sceneId === sceneId,
    sceneId ? app.chatSceneStatuses.live[sceneId] : undefined,
    sceneId ? app.chatSceneStatuses.liveSince.get(sceneId) : undefined,
    sceneId ? app.chatSceneStatuses.outbox.get(sceneId) : undefined,
  );
  const host = useMemo(() => (source ? createChatHost(app, source) : undefined), [app, source]);
  const providerActive = !!useModel(app.plugins).workProvider;
  const chatPanel = useRef<HTMLElement>(null);
  const [chatWidth, setChatWidth] = usePanelWidth('chat', 640);
  useChatBridge(app, panel, host);
  useEffect(() => {
    if (!app.chatSource || app.chatLoading) return;
    app.post({
      type: 'beings:work-provider',
      active: providerActive,
      revision: new URL(app.chatSource).searchParams.get('revision'),
    });
  }, [app, app.chatSource, app.chatLoading, providerActive]);
  useEffect(() => app.start(), [app]);
  const previousStartupNotice = useRef('');
  useEffect(() => {
    const notice = app.snapshot?.notice || '';
    if (notice) app.toast(notice);
    else if (previousStartupNotice.current && app.toastMessage === previousStartupNotice.current)
      app.toast('');
    previousStartupNotice.current = notice;
  }, [app, app.snapshot?.notice]);
  const palette = app.desktopPalette;
  // The built-in Portal palette also sets data-custom-theme. A live editor draft
  // has its own palette and must immediately leave the default presentation.
  const portalLight = palette === defaultThemes.light;
  const portalDark = palette === defaultThemes.dark;
  useLayoutEffect(() => {
    presentColorScheme(renderedColorScheme(app.theme));
    document.body.toggleAttribute('data-portal-light', portalLight);
    document.body.toggleAttribute('data-portal-dark', portalDark);
    applyDesktopTheme(palette);
    const key = dialogueThemeKey(palette);
    if (key) document.body.dataset.dialogueTheme = key;
    else delete document.body.dataset.dialogueTheme;
    if (panel.current) applyDesktopTheme(palette, panel.current);
  }, [app.theme, palette, portalLight, portalDark]);
  useEffect(() => {
    const changed = () => {
      app.postAppearance();
      app.changed();
    };
    window.addEventListener('town:appearance-changed', changed);
    return () => window.removeEventListener('town:appearance-changed', changed);
  }, [app]);
  useLayoutEffect(() => {
    document.documentElement.dataset.platform = app.api?.platform || '';
    document.documentElement.style.setProperty('--reading-size', app.readingSize + 'px');
    document.body.dataset.view = app.view;
  }, [app.view, app.readingSize, app.api]);
  useKeyboard((event) => {
    if (app.startup !== 'ready') return;
    dispatchShortcuts(event, {
      commands: () => runGlobalShortcut(app, 'commands'),
      search: () => runGlobalShortcut(app, 'search'),
      chat: () => runGlobalShortcut(app, 'chat'),
      settings: () => runGlobalShortcut(app, 'settings'),
    });
    if (
      event.key === 'Escape' &&
      !event.isComposing &&
      !document.querySelector('dialog[open]') &&
      app.workspace.open
    )
      app.workspace.toggle(false);
  });
  const account = app.homeState;
  const syncNotice = useSyncNotice(account?.syncFailure);
  const access = account?.access;
  const needsRecheck =
    account?.authenticated && !access && !!(account.accessError || account.error);
  const connectionState = needsRecheck ? 'unavailable' : account?.beingConnection;
  useHomeRefresh({
    enabled: !!account?.authenticated,
    waiting: access?.stage === 'waiting',
    retry: !!account?.retryAccess,
    refresh: app.refreshHome,
  });
  const letterReadAt = access?.stage === 'ready' ? access.readAt : null;
  useEffect(() => {
    if (letterReadAt !== null && app.rereading) {
      app.rereading = false;
      app.changed();
    }
  }, [app, letterReadAt]);
  const { prompt, dismiss, entry, prepareArchive } = useLetterPrompt(
    access,
    account?.authenticated ? account.accountId : undefined,
    HOME_BASE_URL,
  );
  const openLetter = () => {
    app.rereading = true;
    app.changed();
  };
  const gate =
    account?.authenticated && access && (access.stage !== 'ready' || prompt || app.rereading) ? (
      <HomeAccess
        key={JSON.stringify([
          account.contextVersion,
          access.stage,
          'readAt' in access && access.readAt,
          'being' in access && access.being,
          'version' in access && access.version,
        ])}
        access={access}
        fromArchive={app.rereading}
        prepareArchive={prepareArchive}
        close={
          access.stage === 'ready'
            ? () => {
                dismiss();
                app.rereading = false;
                app.changed();
              }
            : undefined
        }
        refresh={app.refreshHome}
        manage={() => void app.homeAction('manage-binding')}
        logout={() => void app.homeAction('logout')}
        request={async (path, body) => {
          const key = await app.api.home?.connectorResources?.access();
          if (!key || !account.contextVersion) throw Error('Missing account');
          const response = await fetch('beings://desktop' + path, {
            method: body ? 'POST' : 'GET',
            headers: {
              'X-Connector-Access': key,
              'X-Home-Context': account.contextVersion,
              ...(body && { 'Content-Type': 'application/json' }),
            },
            body: body ? JSON.stringify(body) : undefined,
            cache: 'no-store',
            credentials: 'omit',
          });
          if (!response.ok) {
            if ([401, 403, 409].includes(response.status)) app.refreshHome();
            throw Error('Home request failed');
          }
          return response.status === 204 ? {} : response.json();
        }}
      />
    ) : null;
  return (
    <SidePanelContext.Provider value={app.occupySidePanel}>
      {gate}
      <ChatHostContext.Provider value={host}>
        <HomeFileViewer
          api={app.api.home}
          scope={JSON.stringify([source, sceneId])}
          onNotice={app.toast}
        >
          <CodeClipboard.Provider value={app.api.copyText}>
            <AttachmentFileViewer
              workRequest={app.work.workRequest}
              isLegacyAcceptedFile={app.work.results.isLegacyAcceptedFile}
              scope={`${app.chatSource}:${app.snapshot?.chatScene?.scene_id || ''}:${app.view === 'work'}`}
            >
              <DshPluginSurfaces />
              <AttachmentImageViewer
                key={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}`}
              />
              <StartupScreen
                desktopStartup
                label={t('startingApp')}
                loading={app.startup === 'loading'}
                hidden={app.startup === 'ready'}
                message={
                  app.startup === 'error'
                    ? t('couldntLoadSettingsTryAgainExisting')
                    : t('startupLoading')
                }
              >
                <button
                  id="startup-retry"
                  className="secondary"
                  hidden={app.startup !== 'error'}
                  onClick={() => void app.initialize()}
                >
                  {commonText('retry')}
                </button>
              </StartupScreen>
              <main id="client-main" hidden={app.startup !== 'ready'}>
                <div className="workspace-body">
                  {app.api.platform === 'darwin' && (
                    <div className="workspace-window-drag" aria-hidden="true" />
                  )}
                  <WorkspaceNavigation app={app} />
                  <div className="workspace-stage">
                    <div
                      className={`workspace-content${app.view !== 'chat' && app.chatSplitVisible ? ' split-chat' : ''}`}
                    >
                      <WorkspaceDrawer
                        as="section"
                        edge="left"
                        animateOnMount={false}
                        ref={chatPanel}
                        id="chat-view"
                        className="view"
                        open={app.chatVisible}
                        style={
                          { '--chat-pane-width': `${chatWidth}px` } as import('react').CSSProperties
                        }
                      >
                        <Topbar model={app} beingStatus={beingStatus} />
                        <SceneRibbon model={app.workspace} name={app.beingNameForCopy} />
                        <PanelResizeHandle
                          panel={chatPanel}
                          label={t('resizeSideChat')}
                          edge="right"
                          width={chatWidth}
                          onResize={setChatWidth}
                          initial={640}
                          min={300}
                          max={1000}
                          disabled={app.view === 'chat' || !app.chatSplitVisible}
                        />
                        <div
                          id="welcome"
                          className={app.homeState?.authenticated ? undefined : 'welcome-login'}
                          hidden={!app.snapshot || !!app.chatSource}
                        >
                          <div className="welcome-intro">
                            <img
                              className="welcome-logo town-logo-light"
                              src={logo}
                              alt="Being"
                              width={88}
                              height={88}
                            />
                            <img
                              className="welcome-logo town-logo-dark"
                              src={logoWhite}
                              alt="Being"
                              width={88}
                              height={88}
                            />
                            <h1>
                              {app.homeState?.authenticated
                                ? t('preparingYourBeing')
                                : t('startWithAnIdea')}
                            </h1>
                            {!app.homeState?.authenticated && (
                              <p>{t('connectYourBeingToContinueChatting')}</p>
                            )}
                            {connectionState === 'checking' && (
                              <p>{t('connectingToYourLinkedBeing')}</p>
                            )}
                            {connectionState === 'not_bound' && <p>{t('setUpOrLinkYourBeing')}</p>}
                            {connectionState === 'unavailable' && <p>{t('signedInOffline')}</p>}
                            {connectionState === 'legacy' && (
                              <p>{t('noConnectionDetailsForYourBeing')}</p>
                            )}
                          </div>
                          {app.homeState?.authenticating ? (
                            <button
                              className="welcome-connect"
                              type="button"
                              onClick={() => void app.homeAction('cancel-login')}
                            >
                              {t('cancelSignIn')}
                            </button>
                          ) : (
                            !app.homeState?.authenticated &&
                            app.api.home && (
                              <button
                                className="welcome-connect welcome-login-button"
                                type="button"
                                disabled={!!app.homeBusy}
                                onClick={() => void app.homeAction('login')}
                              >
                                <span>{t('connectMyBeing')}</span>
                                <span className="welcome-connect-arrow" aria-hidden="true">
                                  <Icon
                                    name="arrow-up-right-16"
                                    width="16"
                                    height="16"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.25"
                                  />
                                </span>
                              </button>
                            )
                          )}
                          {!app.homeState?.authenticated && <LegalLinks />}
                          {connectionState === 'not_bound' && (
                            <button
                              className="welcome-connect"
                              type="button"
                              disabled={!!app.homeBusy}
                              onClick={() =>
                                void app.homeAction(
                                  app.homeState?.needsInitialization
                                    ? 'initialize'
                                    : 'manage-binding',
                                )
                              }
                            >
                              {account?.needsInitialization ? t('setUpBeing') : t('linkBeing')}
                            </button>
                          )}
                          {(connectionState === 'unavailable' ||
                            connectionState === 'not_bound' ||
                            connectionState === 'legacy') && (
                            <button
                              className="button"
                              type="button"
                              disabled={!!app.homeBusy}
                              onClick={
                                needsRecheck
                                  ? app.refreshHome
                                  : () => void app.homeAction('retry-being')
                              }
                            >
                              {t('checkConnectionAgain')}
                            </button>
                          )}
                          {needsRecheck && (
                            <button
                              className="button"
                              type="button"
                              disabled={!!app.homeBusy}
                              onClick={() => void app.homeAction('logout')}
                            >
                              {t('signOut')}
                            </button>
                          )}
                        </div>
                        <div
                          id="chat-frame"
                          ref={panel}
                          role="region"
                          aria-label={t('beingChat')}
                          hidden={!host}
                          data-chat-host="desktop"
                          data-dialogue-theme={dialogueThemeKey(palette)}
                          data-portal-light={portalLight || undefined}
                          data-portal-dark={portalDark || undefined}
                          data-chat-layout={app.chatLayout}
                          data-theme={app.colorScheme}
                        >
                          <ChatApprovalSlot.Provider value={setApprovalSlot}>
                            {host && (
                              <LetterArchive.Provider
                                value={
                                  account?.authenticated &&
                                  entry &&
                                  (account.desktopAccess === 'home' ||
                                    account.desktopAccess === 'linked')
                                    ? { ...entry, open: openLetter }
                                    : null
                                }
                              >
                                <FeedbackProvider app={app}>
                                  <FeishuChatHost
                                    key={JSON.stringify([
                                      source,
                                      account?.accountId,
                                      account?.sessionVersion,
                                    ])}
                                    client={account?.authenticated ? app : undefined}
                                  >
                                    <ChatIdentity.Provider value={chatIdentity}>
                                      <DesktopConversation key={source} host={host} />
                                    </ChatIdentity.Provider>
                                  </FeishuChatHost>
                                </FeedbackProvider>
                              </LetterArchive.Provider>
                            )}
                          </ChatApprovalSlot.Provider>
                          {host && app.chatVisible && app.snapshot?.chatScene && (
                            <ComputerPreview
                              key={JSON.stringify([source, app.snapshot.chatScene.scene_id])}
                              api={app.api}
                              endpoint={app.snapshot.settings.endpoint}
                              sceneId={app.snapshot.chatScene.scene_id}
                              activity={app.chatSceneStatuses.live[app.snapshot.chatScene.scene_id]}
                            />
                          )}
                        </div>
                        <Companion model={app.workspace} />
                      </WorkspaceDrawer>
                      <DrawerPresence open={app.view !== 'chat'}>
                        {app.view !== 'chat' && (
                          <WorkspaceDrawer
                            as="section"
                            id="place-panel"
                            className="place-surface central-place"
                            aria-labelledby="view-title"
                          >
                            <PlaceContent app={app} view={app.view} />
                          </WorkspaceDrawer>
                        )}
                      </DrawerPresence>
                    </div>
                  </div>
                  <SubagentTasks app={app} />
                  <BeingInfo app={app} beingStatus={beingStatus} />
                  <DrawerPresence open={app.subagentSettingsOpen && !app.settingsRoute}>
                    {app.subagentSettingsOpen && !app.settingsRoute && (
                      <SubagentModelSettings app={app} />
                    )}
                  </DrawerPresence>
                  <DrawerPresence
                    open={
                      app.view === 'chat' &&
                      (!app.subagentSettingsOpen || Boolean(app.settingsRoute))
                    }
                  >
                    {app.view === 'chat' &&
                      (!app.subagentSettingsOpen || Boolean(app.settingsRoute)) && (
                        <PluginSidebar
                          model={app.plugins}
                          theme={app.colorScheme}
                          contextKey={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}:${app.town?.live?.generation}`}
                        />
                      )}
                  </DrawerPresence>
                  <Browser model={app} />
                </div>
              </main>
              {!app.settingsRoute && <Diagnostics model={app} />}
              <ChatSearch model={app} />
              <PluginCommands model={app.plugins} />
              {TOWN_ENABLED && app.town && <TownComposer model={app.town} />}
              {TOWN_ENABLED && app.town && app.settingsRoute !== 'town' && (
                <TownAuth model={app.town} />
              )}
              <ClientSettings model={app} />
              <KitInstall model={app.kits} />
              <KitDelete model={app.kits} />
              <PermissionSettings app={app} />
              {app.snapshot?.settings.hasToken && app.work.endpoint && (
                <WorkBlockerDialog key={app.work.endpoint} app={app} />
              )}
              <ToolApprovalDialog
                app={app}
                slot={approvalSlot}
                request={approval}
                setRequest={setApproval}
                toast={
                  <Toast
                    message={app.toastMessage || syncNotice?.message || ''}
                    action={app.toastAction}
                    copied={!!app.toastMessage && app.toastCopied}
                    tone={app.toastMessage ? app.toastTone : syncNotice?.tone}
                    quiet={app.view === 'work'}
                  />
                }
              />
              <DesktopConfirmation api={app.api} />
              <EditContextMenu
                edit={app.api.editSelection}
                rootSelector="#client-main, dialog[open]"
                selectionSelector=".reading-text, .chat-message-body, .dialog-body pre"
              />
            </AttachmentFileViewer>
          </CodeClipboard.Provider>
        </HomeFileViewer>
      </ChatHostContext.Provider>
    </SidePanelContext.Provider>
  );
}
// Keep the rendered destination stable while its drawer exits. The model can
// stop background work immediately without replacing the departing page.
function PlaceContent({ app, view }: { app: AppModel; view: string }) {
  useModel(app.town);
  const plugins = useModel(app.plugins);
  const selectedPlugin =
    plugins.selected?.placement === 'page'
      ? plugins.library.plugins.find(
          (plugin) => plugin.enabled && plugin.manifest.id === plugins.selected?.id,
        )
      : undefined;
  if (view === 'work') return <WorkPlace app={app} />;
  return (
    <>
      <PlaceHeading
        view={view}
        title={
          view === 'ui-examples'
            ? t('interactiveExamples')
            : view === 'plugins'
              ? selectedPlugin?.manifest.name
              : undefined
        }
        actions={
          view !== 'ui-examples' && (
            <>
              <PluginSlots model={app.plugins} />
              {view === 'plugins' && (
                <IconButton
                  className="plugin-manage-button"
                  label={t('managePlugins')}
                  onClick={() => plugins.manage()}
                >
                  <Icon name="more-filled" />
                </IconButton>
              )}
            </>
          )
        }
        chatExpanded={app.chatSplitVisible}
        onToggleChat={app.toggleChatSplit}
        navigate={app.navigate}
        onBack={
          view !== 'ui-examples' && (app.settingsRoute === 'portal' || app.town?.returnView)
            ? app.returnFromPlace
            : undefined
        }
        onForward={
          view !== 'ui-examples' && app.town?.forwardView ? app.forwardFromPlace : undefined
        }
        onClose={view === 'ui-examples' ? () => app.returnFromUIExamples() : app.closePlace}
      />
      {view === 'ui-examples' ? (
        <UIExamplesPlace
          key={`${app.chatSource}:${app.snapshot?.chatScene?.scene_id || ''}:${locale}`}
          app={app}
        />
      ) : (
        <div className="plugin-place-layout">
          <div className="plugin-place-main">
            {view === 'portal' ? (
              <Portal model={app} />
            ) : (
              TOWN_ENABLED &&
              app.town &&
              view !== 'plugins' && (
                <Suspense fallback={<p role="status">{commonText('loading')}</p>}>
                  <Town model={app.town} visible />
                </Suspense>
              )
            )}
            {view === 'plugins' && (
              <Plugins
                model={app.plugins}
                theme={app.colorScheme}
                contextKey={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}:${app.town?.live?.generation}`}
              />
            )}
          </div>
          <PluginSidebar
            model={app.plugins}
            theme={app.colorScheme}
            contextKey={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}:${app.town?.live?.generation}`}
          />
        </div>
      )}
    </>
  );
}

function WorkPlace({ app }: { app: AppModel }) {
  const plugins = useModel(app.plugins);
  const provider = plugins.workProvider;
  const viewingPlugin = !!provider && !!plugins.api;
  const previousPlugin = useRef(viewingPlugin);
  useLayoutEffect(() => {
    if (previousPlugin.current !== viewingPlugin && app.view === 'work') {
      if (!viewingPlugin) app.restoreWorkLocation();
      else {
        const { panel, importing, goalId, itemId, selectedId, resultTurnId, projectId } = app.work;
        if (importing) app.focusWork({ page: 'imports' });
        else if (resultTurnId && selectedId)
          app.focusWork({ page: 'results', id: resultTurnId, taskId: selectedId });
        else if (panel === 'goals') app.focusWork({ page: 'goals', id: goalId || undefined });
        else if (panel === 'items' || panel === 'running')
          app.focusWork({
            page: 'items',
            id: itemId || (isWorkProjectId(projectId) ? projectId : undefined),
          });
        else if (panel === 'sessions')
          app.focusWork({ page: 'sessions', id: selectedId || undefined });
        else
          app.focusWork({
            page: panel,
            id: panel === 'results' && isWorkProjectId(projectId) ? projectId : undefined,
          });
      }
    }
    previousPlugin.current = viewingPlugin;
  }, [app, viewingPlugin]);
  const visibleId =
    app.workLocation.page === 'results' ? app.workLocation.taskId : app.workLocation.id;
  useEffect(() => {
    if (
      !viewingPlugin ||
      app.view !== 'work' ||
      !app.chatSplitVisible ||
      !app.chatSource ||
      app.chatLoading ||
      !visibleId
    )
      return;
    const kind = isWorkProjectId(visibleId)
      ? 'project'
      : workGoalId.test(visibleId) || workItemId.test(visibleId) || workSessionId.test(visibleId)
        ? 'read'
        : '';
    if (!kind) return;
    const revision = new URL(app.chatSource).searchParams.get('revision');
    app.post({ type: 'beings:work-view', revision, href: `beings://work/${visibleId}#${kind}` });
    return () => app.post({ type: 'beings:work-view', revision, href: '' });
  }, [
    app,
    viewingPlugin,
    visibleId,
    app.view,
    app.chatSplitVisible,
    app.chatSource,
    app.chatLoading,
    app.snapshot?.chatScene?.scene_id,
  ]);
  if (!viewingPlugin)
    return (
      <Suspense fallback={<p role="status">{commonText('loading')}</p>}>
        <Work app={app} />
      </Suspense>
    );
  const view = provider.manifest.contributes.workView!;
  return (
    <>
      <PlaceHeading
        view="work"
        title={t('tasks')}
        chatExpanded={app.chatSplitVisible}
        onToggleChat={app.toggleChatSplit}
        navigate={app.navigate}
        onClose={app.closePlace}
      />
      <section className="plugin-page view" aria-label={t('tasksPlugin')}>
        <PluginFrame
          key={`${provider.manifest.id}:${provider.sha256}:${view}:${app.chatSource}:${app.snapshot?.chatScene?.scene_id || ''}:${app.town?.live?.generation}`}
          api={plugins.api}
          model={plugins}
          id={provider.manifest.id}
          view={view}
          theme={app.colorScheme}
          title={provider.manifest.name}
          workLocation={app.workLocation}
          onWorkFocus={app.focusWork}
        />
      </section>
    </>
  );
}
