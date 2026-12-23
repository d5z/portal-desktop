import type {
  HomeConnectorAccount,
  HomeConnectorBeingAccess,
  HomeConnectorInstallation,
  HomeConnectorTool,
} from '../../../shared/home/api';
import { t } from '../../locales/home';
import { AppPermissionSwitch } from '../../shared/components/app-permission';
import { toolKey, usableAccount, type ToggleTool } from '../models/catalog';
import styles from './account-access.module.scss';

export function AccountAccess({
  account,
  installation,
  access,
  being,
  independent,
  busy,
  tools,
  onChange,
  onToggle,
}: {
  account: HomeConnectorAccount;
  installation: HomeConnectorInstallation;
  access: HomeConnectorBeingAccess;
  being: string;
  independent: boolean;
  busy: boolean;
  tools?: HomeConnectorTool[];
  onChange: () => void;
  onToggle: ToggleTool;
}) {
  const usable = usableAccount(account, installation);
  const enabled = tools?.filter((tool) => tool.connection_id === account.id && tool.enabled);
  const status = !access.enabled
    ? t('accountAccessPaused')
    : usable
      ? t('accountAccessActive')
      : t('accountAccessUnavailable');
  return (
    <div className={styles.access}>
      <p className={styles.name}>
        <bdi>{t('selectedAccountName', { name: account.display_name || account.id })}</bdi>
      </p>
      {independent ? (
        <AppPermissionSwitch
          being={being}
          description={status + ' ' + t('cloudAccessScope')}
          checked={access.enabled}
          disabled={busy || (!access.enabled && !usable)}
          onChange={onChange}
        />
      ) : (
        <p className="field-help">{t('accountBindingUnclear')}</p>
      )}
      {enabled && (
        <details className={styles.operations}>
          <summary>{t('accountOperations', { count: enabled.length })}</summary>
          <p className="field-help">
            {enabled.length ? t('accountOperationScope') : t('noAccountOperations')}
          </p>
          {enabled.map((tool) => (
            <div className={styles.operation} key={toolKey(tool)}>
              <div>
                <strong>
                  <bdi>{tool.action || tool.export}</bdi>
                </strong>
                <p>
                  {tool.read_only ? t('readOnly') : t('canModifyThirdPartyData')} ·{' '}
                  {tool.description}
                </p>
                {(!access.enabled || !usable || !tool.account_authorized || !tool.available) && (
                  <p>{t('enabledButCurrentlyUnavailable')}</p>
                )}
              </div>
              <button
                type="button"
                aria-label={t('disableAccountAction', { action: tool.action || tool.export })}
                disabled={busy}
                onClick={() => onToggle(installation.id, tool, false)}
              >
                {t('disableAccountTool')}
              </button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
