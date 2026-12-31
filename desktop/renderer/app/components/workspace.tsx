import { localeTag } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { sceneTitles } from '../../shared/models/scene';
import { useDisclosurePresence } from '../../shared/hooks/use-disclosure-presence';
import { useOutsideDismiss } from '../../shared/hooks/use-menu-dismiss';
import { useEffect, useRef } from 'react';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import { useModel } from '../../shared/hooks/use-model';
import type { WorkspaceModel } from '../models/workspace';
export function SceneRibbon({ model, name }: { model: WorkspaceModel; name: string }) {
  const workspace = useModel(model),
    scene = workspace.scenes.current,
    ref = workspace.scenes.reference || scene;
  const title = ['chat', 'portal', 'work', 'plugins', 'ui-examples'].includes(scene.view)
    ? sceneTitles()[scene.view]
    : scene.title;
  const selected = Boolean(ref.selection),
    discussing = scene.view === 'chat' && selected;
  useEffect(() => {
    document.body.classList.toggle('has-topic', selected);
    document.body.classList.toggle('companion-open', workspace.open);
  }, [selected, workspace.open]);
  return (
    <div className="scene-ribbon">
      <div className="scene-place">
        <span className="scene-orbit" aria-hidden="true">
          ◉
        </span>
        <div>
          <span id="scene-caption" className="scene-caption">
            {discussing
              ? ref.view === 'chat'
                ? t('continueFromThisChat')
                : t('topicFromTitle', { title: ref.title })
              : t('youreHere')}
          </span>
          <h1 id="scene-location">{discussing ? ref.selection!.title : title}</h1>
        </div>
      </div>
      <div className="scene-ribbon-end">
        <span id="scene-invitation" hidden={selected || ['chat', 'portal'].includes(scene.view)}>
          {t('selectContentToReadWithBeing', { name })}
        </span>
        <button
          id="toggle-companion"
          aria-controls="companion-panel"
          aria-expanded={workspace.open}
          hidden={!selected}
          onClick={() => workspace.toggle()}
        >
          {t('continueThisTopic')} <span aria-hidden="true">↗</span>
        </button>
      </div>
    </div>
  );
}
export function Companion({ model }: { model: WorkspaceModel }) {
  const workspace = useModel(model),
    ref = workspace.scenes.reference || workspace.scenes.current;
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = usePanelWidth('companion', 340);
  const present = useDisclosurePresence(workspace.open, 250);
  useOutsideDismiss(
    workspace.open,
    panel,
    () => workspace.toggle(false),
    document.getElementById('toggle-companion') ?? undefined,
  );
  useEffect(() => {
    if (!workspace.open && panel.current?.contains(document.activeElement))
      document.getElementById(ref.selection ? 'toggle-companion' : 'options-trigger')?.focus();
  }, [workspace.open, ref.selection]);
  return (
    <aside
      id="companion-panel"
      ref={panel}
      style={{ width }}
      aria-label={t('readTogether')}
      role="dialog"
      aria-modal="false"
      hidden={!present}
      inert={!workspace.open}
      data-open={workspace.open}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          workspace.toggle(false);
        }
      }}
    >
      <PanelResizeHandle
        panel={panel}
        label={t('resizeSharedReadingPanel')}
        width={width}
        onResize={setWidth}
        initial={340}
        reserve={64}
        disabled={!workspace.open}
      />
      <div className="companion-content">
        <div className="companion-heading">
          <div>
            <h2>{t('readTogether')}</h2>
          </div>
          <button
            id="close-companion"
            className="icon-button close"
            aria-label={t('collapseTopic')}
            onClick={() => workspace.toggle(false)}
          />
        </div>
        <div className="shared-object">
          <h3 id="scene-object-title">{ref.selection?.title}</h3>
          <p id="scene-object-source">
            {ref.selection
              ? `${ref.title} · ${ref.selection.author || ref.identity || t('publicContent')} · ${new Date(ref.observedAt).toLocaleTimeString(localeTag, { hour: '2-digit', minute: '2-digit' })}`
              : ''}
          </p>
          <blockquote id="scene-object-text">{ref.selection?.excerpt}</blockquote>
        </div>
        <button
          id="scene-compose"
          className="primary"
          disabled={!ref.selection || !workspace.scenes.being || Boolean(workspace.draftRequest)}
          onClick={() => workspace.compose()}
        >
          {t('addToChat')} <span aria-hidden="true">↗</span>
        </button>
        <p className="scene-disclosure">{t('onlyTheQuoteAndSourceWill')}</p>
        <div className="object-actions">
          <button
            id="scene-return"
            hidden={!workspace.scenes.reference}
            onClick={() => workspace.returnToSource()}
          >
            {t('backToSource')}
          </button>
          <button id="scene-clear" onClick={() => workspace.clear()}>
            {t('endTopic')}
          </button>
        </div>
      </div>
    </aside>
  );
}
