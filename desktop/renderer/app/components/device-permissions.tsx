import { t as deviceName } from '../../shared/locales/device-names';
import { Fragment, useEffect, useId, useState } from 'react';
import {
  systemApps,
  siteRules,
  websiteOrigin,
  type DeviceCapability,
  type SystemApp,
  type DevicePermissions,
  type DeviceChange,
  type SiteRule,
} from '../../../shared/devices';
import type { AppModel } from '../models/app';
import { t } from '../../locales/app';
import { t as common } from '../../shared/locales/common';
import { SettingsItem } from '../../shared/components/settings-surface';
import styles from './device-permissions.module.scss';

import { AppChoice, GrantTarget, grantTitle, ruleLabel } from './app-grant';

function SiteEditor({
  data,
  original,
  save,
  cancel,
}: {
  data: DevicePermissions;
  original?: string;
  save: (change: DeviceChange) => void;
  cancel: () => void;
}) {
  const [address, setAddress] = useState(original ?? '');
  const [rule, setRule] = useState<SiteRule>(original ? data.sites[original] : 'ask');
  const id = useId();
  const origin = websiteOrigin(address);
  const error = !address.trim()
    ? undefined
    : !origin
      ? t('siteInvalid')
      : origin !== original && Object.hasOwn(data.sites, origin)
        ? t('siteDuplicate')
        : undefined;
  return (
    <div className={styles.editor}>
      <label htmlFor={id}>{t('siteAddress')}</label>
      <input
        type="url"
        id={id}
        value={address}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={!!error}
        aria-describedby={id + '-help'}
        onChange={(event) => setAddress(event.target.value)}
      />
      <p id={id + '-help'} role={error ? 'alert' : undefined}>
        {error ?? t('siteExact')}
      </p>
      <div className={styles.actions}>
        <select
          value={rule}
          aria-label={t('sitePolicy')}
          onChange={(event) => setRule(event.target.value as SiteRule)}
        >
          {siteRules.map((value) => (
            <option key={value} value={value}>
              {ruleLabel(value)}
            </option>
          ))}
        </select>
        <button type="button" onClick={cancel}>
          {common('cancel')}
        </button>
        <button
          type="button"
          className="primary"
          disabled={!origin || !!error}
          onClick={() => origin && save({ kind: 'site', original, origin, rule })}
        >
          {common('save')}
        </button>
      </div>
      <p>
        {rule === 'ask'
          ? t('siteAskHint')
          : rule === 'allow'
            ? t('siteAllowHint')
            : t('siteDenyHint')}
      </p>
    </div>
  );
}

export function DeviceSettings({ api }: { api: AppModel['api'] }) {
  const [managed, manage] = useState<SystemApp>();
  const [editing, edit] = useState<{ key: string; rule: SiteRule }>();
  const [data, setData] = useState<DevicePermissions>();
  const [errorKey, setError] = useState<'load' | 'save'>();
  const error = errorKey ? t(errorKey === 'load' ? 'deviceLoadFailed' : 'deviceSaveFailed') : '';
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const [editor, setEditor] = useState<{ original?: string }>();
  const id = useId();
  useEffect(() => {
    let active = true;
    api.devicePermissions!().then(
      (value) => {
        if (active) setData(value);
      },
      () => {
        if (active) setError('load');
      },
    );
    return () => {
      active = false;
    };
  }, [api, retry]);
  const save = async (change: DeviceChange) => {
    if (!data || pending) return;
    setPending(true);
    setError(undefined);
    try {
      const next = await api.changeDevicePermission!(data.scope, data.revision, change);
      setData(next);
      edit(undefined);
      if (
        managed &&
        (!next.enabled.includes(managed) || !next.appGrants?.some((g) => g.source === managed))
      )
        manage(undefined);
      if (change.kind === 'site' || change.kind === 'remove') setEditor(undefined);
    } catch {
      setError('save');
    } finally {
      setPending(false);
    }
  };
  const labels = {
    screenCapture: deviceName('screenCapture'),
    inputControl: deviceName('inputControl'),
    microphone: deviceName('microphone'),
    camera: deviceName('camera'),
    calendar: deviceName('calendar'),
    contacts: deviceName('contacts'),
    mail: deviceName('mail'),
    reminders: deviceName('reminders'),
    notes: deviceName('notes'),
    photos: deviceName('photos'),
  };
  const toggle = (key: DeviceCapability, description?: string, app?: SystemApp) => {
    const enabled = !!data?.enabled.includes(key);
    const control = id + '-' + key;
    return (
      <SettingsItem
        key={key}
        label={app ? <label htmlFor={control}>{labels[key]}</label> : labels[key]}
        htmlFor={app ? undefined : control}
        descriptionId={control + '-info'}
        description={description ?? (enabled ? t('systemUnverified') : undefined)}
      >
        {app && (
          <button
            type="button"
            aria-expanded={managed === app}
            aria-controls={managed === app ? control + '-grants' : undefined}
            aria-label={t('appManageNamed', { source: labels[key] })}
            onClick={() => {
              manage(managed === app ? undefined : app);
              edit(undefined);
            }}
          >
            {t('appManage')}
          </button>
        )}
        <input
          id={control}
          type="checkbox"
          role="switch"
          aria-label={labels[key]}
          checked={enabled}
          aria-describedby={description || enabled ? control + '-info' : undefined}
          onChange={() => void save({ kind: 'switch', capability: key, enabled: !enabled })}
        />
      </SettingsItem>
    );
  };
  return (
    <div className={styles.group}>
      <h3>{t('screenHeading')}</h3>
      {error && (
        <div className={styles.actions}>
          <p role="alert">{error}</p>
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setError(undefined);
              setData(undefined);
              setEditor(undefined);
              setRetry((value) => value + 1);
            }}
          >
            {common('refresh')}
          </button>
        </div>
      )}
      {!data && !error && <p role="status">{common('loading')}</p>}
      {data && (
        <fieldset disabled={pending} aria-busy={pending}>
          {toggle(
            'screenCapture',
            api.platform === 'win32' ? t('windowsCapture') : t('screenCaptureScope'),
          )}
          {toggle(
            'inputControl',
            api.platform === 'win32' ? t('windowsControl') : t('inputControlScope'),
          )}
          <h3>{t('audioVideoHeading')}</h3>
          {toggle('microphone', t('microphoneScope'))}
          {toggle('camera', t('cameraScope'))}
          <section className={styles.sites}>
            <div className={styles.actions}>
              <h3>{t('sitePermissions')}</h3>
              <button type="button" disabled={!!editor} onClick={() => setEditor({})}>
                {t('siteAdd')}
              </button>
            </div>
            <p>
              <strong>{t('siteCloudLimit')}</strong> {t('siteScope')}
            </p>
            {editor && (
              <SiteEditor
                data={data}
                original={editor.original}
                save={(change) => void save(change)}
                cancel={() => setEditor(undefined)}
              />
            )}
            {Object.entries(data.sites).map(([origin, rule]) => (
              <div className={styles.row} key={origin}>
                <div>
                  <bdi>{origin}</bdi>
                  <p>{ruleLabel(rule)}</p>
                </div>
                <button
                  type="button"
                  disabled={!!editor}
                  aria-label={t('siteEditNamed', { origin })}
                  onClick={() => setEditor({ original: origin })}
                >
                  {t('siteEdit')}
                </button>
                <button
                  type="button"
                  disabled={!!editor}
                  aria-label={t('siteRemoveNamed', { origin })}
                  onClick={() => void save({ kind: 'remove', origin })}
                >
                  {t('siteRemove')}
                </button>
              </div>
            ))}
          </section>
          <h3>{t('systemApps')}</h3>
          <p>{api.platform === 'darwin' ? t('systemCalendarScope') : t('systemScope')}</p>
          {systemApps.map((key) => {
            if (!data.enabled.includes(key)) return toggle(key);
            const picker = key === 'contacts' || key === 'photos';
            const status = picker ? undefined : data[`${key}Status`];
            const automation = key === 'mail' || key === 'notes';
            const system = status
              ? {
                  granted: automation ? t('automationGranted') : t('calendarGranted'),
                  denied: automation ? t('automationMissing') : t('calendarMissing'),
                  restricted: t('calendarBlocked'),
                  unknown: t('calendarUnknown'),
                }[status]
              : picker && api.platform === 'darwin'
                ? t('contactStatus')
                : t('systemUnverified');
            const records = data.appGrants?.filter((g) => g.source === key);
            const description =
              api.platform === 'win32' && !status
                ? t('windowsSystemPicker')
                : records?.length
                  ? system
                  : t('appNoGrants') + ' · ' + system;
            if (!records?.length) return toggle(key, description);
            return (
              <Fragment key={key}>
                {toggle(key, description, key)}
                {managed === key && (
                  <section className={styles.sites} id={id + '-' + key + '-grants'}>
                    <h4>
                      {labels[key]} · {t('appScopeOwner', { being: data.being ?? '' })}
                    </h4>
                    {records.map((g) => (
                      <div key={g.key} className={styles.row}>
                        <div>
                          <strong>{grantTitle(g, labels[key])}</strong>
                          <GrantTarget scope={g} />
                          {editing?.key === g.key ? (
                            <div className={styles.editor}>
                              <AppChoice
                                existing
                                value={editing.rule}
                                onChange={(rule) => edit({ key: g.key, rule })}
                              />
                              <div className={styles.actions}>
                                <button type="button" onClick={() => edit(undefined)}>
                                  {common('cancel')}
                                </button>
                                <button
                                  type="button"
                                  className="primary"
                                  onClick={() =>
                                    void save({ kind: 'appRule', key: g.key, rule: editing.rule })
                                  }
                                >
                                  {t('appSetting')}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <p>{ruleLabel(g.rule)}</p>
                          )}
                        </div>
                        {editing?.key !== g.key && (
                          <button
                            type="button"
                            disabled={!!editing}
                            onClick={() => edit({ key: g.key, rule: g.rule })}
                          >
                            {t('siteEdit')}
                          </button>
                        )}
                      </div>
                    ))}
                  </section>
                )}
              </Fragment>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}
