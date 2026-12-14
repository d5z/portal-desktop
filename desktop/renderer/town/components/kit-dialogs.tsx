import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { Fragment } from 'react';
import type { TownModel } from '../models/town';
import { useModel } from '../../shared/hooks/use-model';
import { Dialog } from '../../shared/components/dialog';
export function KitInstall({ model }: { model: TownModel }) {
  const tools = useModel(model).tools,
    plan = tools.plan;
  return (
    <Dialog
      open={Boolean(plan)}
      busy={tools.installBusy}
      aria-labelledby="kit-install-title"
      onClose={() => tools.closeInstall()}
    >
      {plan && (
        <form
          className="kit-install-form"
          onSubmit={(event) => {
            event.preventDefault();
            void tools.install();
          }}
        >
          <div className="dialog-heading">
            <h2 id="kit-install-title">
              {commonText('install')} {plan.name}
            </h2>
            <button
              className="close"
              type="button"
              aria-label={t('cancelKitInstallation')}
              disabled={tools.installBusy}
              onClick={() => tools.closeInstall()}
            />
          </div>
          <div className="dialog-body">
            <p>{plan.description}</p>
            <p className="card-meta">
              v{plan.version} · {t('declaredTools', { count: plan.tools })}
            </p>
            <p className="field-help">
              {plan.dependency === 'npm'
                ? t('npmInstallNotice')
                : plan.dependency === 'python'
                  ? t('pythonInstallNotice')
                  : t('discoveryNotice')}
            </p>
            {plan.notes && <p className="field-help">{plan.notes}</p>}
            {plan.environment.map((field) => (
              <Fragment key={field.name}>
                <label htmlFor={'kit-env-' + field.name}>
                  {field.name + (field.required ? ' *' : t('optional'))}
                </label>
                <input
                  id={'kit-env-' + field.name}
                  type="password"
                  autoComplete="off"
                  required={field.required}
                  disabled={tools.installBusy}
                  value={tools.environment[field.name] || ''}
                  onChange={(event) => {
                    tools.environment[field.name] = event.target.value;
                    model.changed();
                  }}
                />
                <p className="field-help">{field.description}</p>
              </Fragment>
            ))}
            {plan.environment.length > 0 && (
              <p className="field-help">{t('settingsAreStoredInTheKits')}</p>
            )}
            <p className="form-error" role="alert">
              {tools.installError}
            </p>
          </div>
          <div className="dialog-footer">
            <span>{t('refreshKitList')}</span>
            <button className="primary" type="submit" disabled={tools.installBusy}>
              {tools.installBusy
                ? t('installing')
                : tools.installRetried
                  ? t('retryInstallation')
                  : commonText('install')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function KitDelete({ model }: { model: TownModel }) {
  const tools = useModel(model).tools,
    kit = tools.pendingDelete;
  return (
    <Dialog
      open={Boolean(kit)}
      onClose={() => tools.cancelDelete()}
      aria-labelledby="kit-delete-title"
    >
      {kit && (
        <>
          <div className="dialog-heading">
            <h2 id="kit-delete-title">{t('deleteLocalKit')}</h2>
            <button
              className="close"
              type="button"
              aria-label={t('cancelKitDeletion')}
              onClick={() => tools.cancelDelete()}
            />
          </div>
          <div className="dialog-body">
            <p>{t('delete', { name: kit.name })}</p>
            <p className="field-help">{t('thisDeletesLocalKitFilesDependencies')}</p>
          </div>
          <div className="dialog-footer">
            <button type="button" onClick={() => tools.cancelDelete()}>
              {commonText('cancel')}
            </button>
            <button
              className="danger-action"
              type="button"
              onClick={() => void tools.confirmDelete()}
            >
              {t('deleteLocalKit')}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
