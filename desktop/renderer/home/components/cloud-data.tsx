import { useEffect, useState } from 'react';
import type { HomeAPI, HomeState } from '../../../shared/home/api';
import { impactFor, type ResourceAction } from '../../../shared/home/privacy';
import { t } from '../../locales/privacy';
import { t as common } from '../../shared/locales/common';
import { PrivacyError, privacyRequest } from '../services/privacy';
import styles from './cloud-data.module.scss';

const actions = () =>
  [
    ['close_computer', t('closeComputer'), t('keep')],
    ['close_filesystem', t('closeFilesystem'), t('erase')],
    ['reopen_filesystem', t('reopenFilesystem'), t('empty')],
    ['reopen_computer', t('reopenComputer'), t('start')],
  ] as const;
const resourceLabels = () => {
  const names = new Map(
    Object.entries({
      computer: t('computer'),
      filesystem: t('filesystem'),
      private_home: t('privateHome'),
      work: t('work'),
      workspace: t('workspace'),
      browser_profile: t('browser'),
      account: t('account'),
      being: t('being'),
      heart: 'Heart',
      external_grants: t('grants'),
      backups: t('backups'),
      enabled: t('enabled'),
      closed: t('closed'),
      closing: t('closing'),
      opening: t('opening'),
      blocked: t('blocked'),
      unprovisioned: t('unprovisioned'),
      pending: t('pending'),
      succeeded: t('succeeded'),
      failed: t('failed'),
    }),
  );
  return (name: string) => names.get(name) ?? name;
};

export function CloudData({ api }: { api: HomeAPI }) {
  const label = resourceLabels();
  const [state, setState] = useState<HomeState>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const progress = state?.resourceProgress;
  const lifecycle = state?.lifecycle;
  const waiting =
    !!(progress && !['failed', 'succeeded', 'blocked'].includes(progress.status)) ||
    [lifecycle?.computer, lifecycle?.filesystem].some(
      (value) => value === 'closing' || value === 'opening',
    );
  useEffect(() => {
    let disposed = false;
    const receive = (next: HomeState) => {
      if (!disposed)
        setState((previous) =>
          previous && (previous.revision ?? 0) > (next.revision ?? 0) ? previous : next,
        );
    };
    const unsubscribe = api.subscribe(receive);
    void api.refreshComputer().then(receive, () => {
      if (!disposed) setError(t('unknown'));
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [api]);
  useEffect(() => {
    if (!waiting || lifecycle?.filesystem === 'blocked') return;
    let delay = 3500,
      disposed = false;
    const poll = async () => {
      try {
        await api.refreshComputer();
      } catch {
        if (!disposed) setError(t('unknown'));
      }
      delay = Math.min(30000, delay * 1.4);
      if (!disposed) timer = setTimeout(poll, delay);
    };
    let timer = setTimeout(poll, delay);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [api, waiting, progress?.id, lifecycle?.filesystem]);
  const refresh = async () => {
    setRefreshing(true);
    setError('');
    try {
      await api.refreshComputer();
    } catch {
      setError(t('unknown'));
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <div className={styles.panel}>
      <header>
        <span>{state?.username}</span>
        <button type="button" disabled={refreshing} onClick={() => void refresh()}>
          {t('check')}
        </button>
      </header>
      {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
      {!state ? (
        <p>{common('connecting')}</p>
      ) : state.binding !== 'matched' || !state.contextVersion ? (
        <p>{t('needHome')}</p>
      ) : !lifecycle ? (
        <p>{t('noPreview')}</p>
      ) : (
        <>
          <dl>
            <div>
              <dt>{t('computer')}</dt>
              <dd>{label(lifecycle.computer)}</dd>
            </div>
            <div>
              <dt>{t('filesystem')}</dt>
              <dd>{label(lifecycle.filesystem)}</dd>
            </div>
          </dl>
          {progress && (
            <section role="status">
              <strong>
                {actions().find(([key]) => key === progress.action)?.[1]} · {label(progress.status)}
              </strong>
              <p>{[progress.phase, progress.error_code].filter(Boolean).join(' · ')}</p>
              <code>{progress.id}</code>
              {state.resourceUnsaved && <p role="alert">{t('receiptUnsaved')}</p>}
            </section>
          )}
          <ResourceChoices
            key={state.contextVersion}
            api={api}
            state={state}
            disabled={!!state.error || !!state.pending || waiting || refreshing}
          />
        </>
      )}
    </div>
  );
}

function ResourceChoices({
  api,
  state,
  disabled,
}: {
  api: HomeAPI;
  state: HomeState;
  disabled: boolean;
}) {
  const label = resourceLabels();
  const lifecycle = state.lifecycle!;
  const [selection, select] = useState<{ action: ResourceAction; revision: string }>();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const choices = actions().filter(([action]) => impactFor(lifecycle, action));
  const selected =
    selection &&
    choices.find(
      ([action]) => action === selection.action && selection.revision === lifecycle.revision,
    );
  if (selection && !selected) {
    select(undefined);
    setPassword('');
    if (!busy) setMessage(t('changed'));
  }
  const impact = selected && impactFor(lifecycle, selected[0]);
  const needsPassword = selected?.[0] === 'close_filesystem';
  const tooLong = new TextEncoder().encode(password).length > 512;
  const submit = async () => {
    if (!selected || !impact || busy || disabled || !state.contextVersion) return;
    const [action] = selected;
    const body = {
      confirmed: true,
      revision: lifecycle.revision,
      ...(needsPassword ? { current_password: password } : {}),
    };
    setPassword('');
    setMessage('');
    setBusy(true);
    try {
      await privacyRequest(api, state.contextVersion, action, body);
      select(undefined);
    } catch (error) {
      if (!(error instanceof PrivacyError && error.code === 'verification_failed'))
        select(undefined);
      setMessage(error instanceof PrivacyError ? error.message : t('unknown'));
    } finally {
      await api.refreshComputer().catch(() => setMessage(t('unknown')));
      setBusy(false);
    }
  };
  return (
    <>
      {message && <p role="alert">{message}</p>}

      {selected && impact ? (
        <section>
          <h3>{selected[1]}</h3>
          <p>{selected[2]}</p>
          {(
            [
              [t('willClose'), impact.will_close],
              [t('willErase'), impact.will_erase],
              [t('willKeep'), impact.will_keep],
            ] as const
          ).map(([heading, items]) => (
            <p key={heading}>
              <strong>{heading}</strong>　{items.map(label).join(' · ') || t('none')}
            </p>
          ))}
          {impact.irreversible && <strong className={styles.warning}>{t('irreversible')}</strong>}
          {needsPassword && (
            <label>
              {t('password')}
              <input
                type="password"
                autoComplete="off"
                disabled={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              {tooLong && <span role="alert">{t('tooLong')}</span>}
            </label>
          )}
          <footer>
            <button
              disabled={busy}
              onClick={() => {
                select(undefined);
                setPassword('');
                setMessage('');
              }}
            >
              {common('cancel')}
            </button>
            <button
              className={impact.irreversible ? styles.warning : styles.primary}
              disabled={busy || disabled || (needsPassword && (!password || tooLong))}
              onClick={() => void submit()}
            >
              {t('confirm', { action: selected[1] })}
            </button>
          </footer>
        </section>
      ) : (
        <>
          {choices.some(([key]) => key.startsWith('close_')) && (
            <>
              <h3>{t('keepFiles')}</h3>
              <p>{t('retained')}</p>
            </>
          )}
          {!choices.length && !disabled && <p>{t('noPreview')}</p>}
          {choices.map(([action, title, description]) => (
            <section key={action}>
              <p>{description}</p>
              <button
                disabled={disabled || busy}
                onClick={() => {
                  setPassword('');
                  setMessage('');
                  select({ action, revision: lifecycle.revision });
                }}
              >
                {title}
              </button>
            </section>
          ))}
        </>
      )}
    </>
  );
}
