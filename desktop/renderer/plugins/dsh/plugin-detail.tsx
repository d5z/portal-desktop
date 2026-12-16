import { t } from '../../locales/plugins';
import { t as commonText } from '../../shared/locales/common';
import { SmallMenuDetails } from '../../shared/components/small-menu-details';
import { Icon } from '../../shared/icons/icon';
import { DshConfigForm } from './config-form';

import type { DshPlugin, DshPluginAPI } from '../../../shared/plugins/dsh';
import { DshSlot, type DshClientRuntime } from './runtime';
import { DshLimitations, PluginBoundary } from './plugin-boundary';
import { pluginIssue } from './issue';

export function DshPluginDetail({
  runtime,
  selected,
  busy,
  canActivate,
  formRevision,
  onFormState,
  requestLeave,
  close,
  act,
}: {
  runtime: DshClientRuntime;
  selected: DshPlugin;
  busy: boolean;
  canActivate: boolean;
  formRevision: number;
  onFormState(state: { dirty: boolean; busy: boolean }): void;
  requestLeave(action: () => void): void;
  close(): void;
  act(operation: (api: DshPluginAPI) => Promise<unknown>, target?: string): Promise<boolean>;
}) {
  const entries = runtime.settingsSlots.filter((slot) => slot.owner === selected.id);
  const views = runtime.configurationViews.filter(
    (view) =>
      view.owner === selected.id &&
      view.autoGenerate &&
      Object.keys(view.schema?.dict || {}).length,
  );
  const selectedIssue = pluginIssue(selected, runtime.errors[selected.id]);
  const settingsAvailable = selected.enabled && !runtime.needsReload(selected.id);
  return (
    <section
      className="settings-detail-page"
      id={`dsh-detail-${selected.id}`}
      aria-label={t('pluginSettingsTitle', { id: selected.id })}
    >
      <div className="dsh-detail-summary">
        <details>
          <summary>{t('pluginInfo')}</summary>
          {selected.meta && <strong>{runtime.locale.resolveText(selected.meta.title)}</strong>}
          <p>
            {runtime.locale.resolveText(selected.meta?.description ?? selected.description ?? '')}
          </p>
        </details>
        <div className="dsh-actions">
          <button
            className="secondary"
            disabled={busy || (!selected.enabled && !canActivate)}
            onClick={() =>
              requestLeave(
                () => void act((api) => api.enable(selected.id, !selected.enabled), selected.id),
              )
            }
          >
            {selected.enabled ? t('disable') : t('enable')}
          </button>
          <SmallMenuDetails
            className="dsh-more"
            summary={t('manage')}
            surfaceClassName="dsh-more-actions"
            inline
          >
            <button
              disabled={busy || !canActivate}
              onClick={() =>
                requestLeave(() => void act((api) => api.install(selected.source), selected.id))
              }
            >
              {t('updateOrReinstall')}
            </button>
            <button
              className="danger-action"
              disabled={busy}
              onClick={() =>
                requestLeave(
                  () =>
                    void act(async (api) => {
                      const removed = await api.remove(selected.id);
                      if (removed !== false) runtime.openManager();
                      return removed;
                    }),
                )
              }
            >
              {t('uninstall')}
            </button>
          </SmallMenuDetails>
        </div>
      </div>
      {selectedIssue && (
        <div
          id={`dsh-issue-${selected.id}`}
          className="dsh-plugin-issue"
          tabIndex={-1}
          role="group"
          aria-label={t('pluginMessage', { id: selected.id, message: selectedIssue.title })}
          aria-describedby={`dsh-reason-${selected.id}`}
        >
          <Icon name="info-20" />
          <div>
            <strong>{selectedIssue.title}</strong>
            <p id={`dsh-reason-${selected.id}`}>{selectedIssue.reason}</p>
            {selectedIssue.detail && (
              <details>
                <summary>{t('viewErrorDetails')}</summary>
                <p>{selectedIssue.detail}</p>
              </details>
            )}
          </div>
        </div>
      )}

      {settingsAvailable && (
        <>
          {entries.length + views.length > 1 && (
            <nav className="dsh-detail-tabs" aria-label={t('currentPluginSettings')}>
              {entries.map((slot, index) => (
                <button
                  key={`${slot.name}:${slot.key || slot.id || index}`}
                  aria-current={
                    runtime.panel === slot ||
                    (runtime.panel?.name === slot.name &&
                      runtime.panel?.key === slot.key &&
                      runtime.panel?.id === slot.id)
                      ? 'page'
                      : undefined
                  }
                  onClick={() =>
                    requestLeave(() => {
                      runtime.configuration = undefined;
                      runtime.panel = slot;
                      runtime.changed();
                    })
                  }
                >
                  {slot.label ||
                    (entries.length === 1
                      ? commonText('settings')
                      : slot.id || slot.key || t('numberedSettings', { index: index + 1 }))}
                </button>
              ))}
              {views.map((view) => (
                <button
                  key={view.ns}
                  aria-current={runtime.configuration?.ns === view.ns ? 'page' : undefined}
                  onClick={() =>
                    requestLeave(() => {
                      runtime.panel = undefined;
                      runtime.configuration = view;
                      runtime.changed();
                    })
                  }
                >
                  {entries.length
                    ? views.length === 1
                      ? t('advancedSettings')
                      : t('namespaceSettings', { ns: view.ns })
                    : view.ns}
                </button>
              ))}
            </nav>
          )}
          {runtime.configuration ? (
            <PluginBoundary resetKey={runtime.lifecycleVersion}>
              <DshConfigForm
                key={`${runtime.configuration.ns}:${formRevision}`}
                view={runtime.configuration}
                onState={onFormState}
              />
            </PluginBoundary>
          ) : runtime.panel ? (
            <div
              className="dsh-plugin-content"
              key={`${runtime.panel.owner}:${runtime.panel.name}:${runtime.panel.id || runtime.panel.key}`}
            >
              <PluginBoundary resetKey={runtime.lifecycleVersion}>
                <DshSlot
                  name={runtime.panel.name}
                  owner={{ close }}
                  options={{ only: runtime.panel.id, entryKey: runtime.panel.key }}
                />
              </PluginBoundary>
            </div>
          ) : (
            <p className="field-help">{t('emptySettings')}</p>
          )}
        </>
      )}
      <DshLimitations owner={selected.id} />
    </section>
  );
}
