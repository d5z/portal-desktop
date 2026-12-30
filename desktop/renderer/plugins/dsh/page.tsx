import { useState, useRef, useEffect } from 'react';
import { TOWN_ENABLED } from '../../../shared/environment';
import { t as commonText } from '../../shared/locales/common';
import { DshPluginManager } from './plugin-manager';
import { DshLimitations, PluginBoundary } from './plugin-boundary';
import { t } from '../../locales/plugins';
import { WorkspaceDrawer, DrawerPresence } from '../../shared/components/workspace-drawer';
import { createPortal } from 'react-dom';
import { Icon } from '../../shared/icons/icon';
import { DshNavigation } from './navigation';
import { useModel } from '../../shared/hooks/use-model';
import { dshRuntime, DshSlot, DshSurfaceContext } from './runtime';
import './styles.scss';

export function DshPluginSurfaces() {
  const runtime = useModel(dshRuntime);
  return (
    <PluginBoundary resetKey={runtime.lifecycleVersion} fallback={<DshPluginContent degraded />}>
      <DshRoot />
    </PluginBoundary>
  );
}
function DshRoot() {
  const runtime = useModel(dshRuntime);
  return (
    <DshSurfaceContext.Provider value={<DshPluginContent />}>
      {runtime.renderRoot() ?? <DshPluginContent />}
    </DshSurfaceContext.Provider>
  );
}

function DshPluginContent({ degraded = false }: { degraded?: boolean }) {
  const runtime = useModel(dshRuntime);
  const rightbarSlot = useRef<HTMLDivElement>(null);
  const [drawerHost, setDrawerHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setDrawerHost(document.querySelector<HTMLElement>('.workspace-body'));
  }, []);
  const [rightbarWidth, setRightbarWidth] = useState(400);
  useEffect(() => {
    if (!runtime.rightbar.open || !rightbarSlot.current) return;
    const observer = new ResizeObserver(([entry]) => setRightbarWidth(entry.contentRect.width));
    observer.observe(rightbarSlot.current);
    return () => observer.disconnect();
  }, [runtime.rightbar.open]);
  const [completed, setCompleted] = useState<string[]>([]);
  const [explicitStep, setExplicitStep] = useState<string>();
  const onboarding = runtime.slots
    .filter((s) => s.name === 'settings.onboarding')
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .find((s) => (explicitStep ? s.id === explicitStep : !completed.includes(s.id!)));
  return (
    <>
      <DshPluginManager runtime={runtime} degraded={degraded} />
      <DshNavigation boundary={PluginBoundary} openOnboarding={(id) => setExplicitStep(id)} />
      {runtime.mainPanel && (
        <section className="dsh-main-panel">
          <header>
            <button
              className="secondary"
              onClick={() => {
                runtime.selectPanel(null);
              }}
            >
              {TOWN_ENABLED ? t('backToTown') : commonText('back')}
            </button>
          </header>
          <PluginBoundary key={runtime.mainPanel} resetKey={runtime.lifecycleVersion}>
            <DshSlot name="main" options={{ entryKey: runtime.mainPanel }} />
          </PluginBoundary>
        </section>
      )}
      {drawerHost &&
        createPortal(
          <DrawerPresence open={runtime.rightbar.open}>
            {runtime.rightbar.open && (
              <WorkspaceDrawer
                className={`dsh-rightbar ${runtime.rightbar.fullscreen ? 'fullscreen' : ''}`}
                aria-label={t('pluginActionPanel')}
              >
                <header className="dsh-rightbar-heading">
                  <h2>
                    {runtime.sidebarTabs
                      .find((tab) => tab.id === runtime.activeSidebarTab)
                      ?.title() || t('pluginPanel')}
                  </h2>
                  <button
                    aria-label={
                      runtime.rightbar.fullscreen
                        ? t('restorePluginSidebar')
                        : t('expandPluginSidebar')
                    }
                    title={
                      runtime.rightbar.fullscreen
                        ? t('restorePluginSidebar')
                        : t('expandPluginSidebar')
                    }
                    aria-pressed={runtime.rightbar.fullscreen}
                    onClick={() => runtime.toggleRightbarFullscreen()}
                  >
                    <Icon name={runtime.rightbar.fullscreen ? 'split-panel' : 'expand'} />
                  </button>
                  <button
                    aria-label={t('closePluginSidebar')}
                    title={t('closePluginSidebar')}
                    onClick={() => runtime.closeRightbar()}
                  >
                    <Icon name="close" />
                  </button>
                </header>
                <PluginBoundary resetKey={runtime.lifecycleVersion}>
                  <div className="dsh-rightbar-content">
                    <DshLimitations
                      owner={
                        runtime.slots.find(
                          (slot) =>
                            slot.name === 'sidebar.right.pane.tab' &&
                            slot.key === runtime.activeSidebarTab,
                        )?.owner
                      }
                    />
                    <div className="dsh-pane-slot" ref={rightbarSlot}>
                      {runtime.activeSidebarTab ? (
                        <DshSlot
                          name="sidebar.right.pane.tab"
                          options={{ entryKey: runtime.activeSidebarTab }}
                        />
                      ) : (
                        <DshSlot
                          name="rightbar"
                          owner={{ width: rightbarWidth, viewportWidth: innerWidth, canShow: true }}
                        />
                      )}
                    </div>
                  </div>
                </PluginBoundary>
              </WorkspaceDrawer>
            )}
          </DrawerPresence>,
          drawerHost,
        )}
      {onboarding && (
        <PluginBoundary key={onboarding.id}>
          <DshSlot
            name="settings.onboarding"
            options={{ only: onboarding.id }}
            owner={{
              stepId: onboarding.id,
              explicit: !!explicitStep,
              complete: () => {
                setCompleted((previous) => [...previous, onboarding.id!]);
                setExplicitStep(undefined);
              },
              openSection: (id: string) => {
                runtime.openSettingsSection(id);
              },
            }}
          />
        </PluginBoundary>
      )}
      <div className="dsh-shell-overlay">
        <PluginBoundary resetKey={runtime.lifecycleVersion}>
          <DshSlot name="shell.overlay" />
        </PluginBoundary>
        <PluginBoundary resetKey={runtime.lifecycleVersion}>
          <DshSlot name="overlay" />
        </PluginBoundary>
        <PluginBoundary resetKey={runtime.lifecycleVersion}>
          <DshSlot name="app.overlay" />
        </PluginBoundary>
      </div>
    </>
  );
}
