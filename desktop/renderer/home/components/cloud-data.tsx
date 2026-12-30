import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HomeAPI, HomeState } from '../../../shared/home/api';
import { impactFor, type ResourceAction } from '../../../shared/home/privacy';
import { t } from '../../locales/privacy';
import { t as common } from '../../shared/locales/common';
import { PrivacyError, privacyRequest } from '../services/privacy';
import { Icon } from '../../shared/icons/icon';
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

type CloudState = Pick<
  HomeState,
  | 'revision'
  | 'binding'
  | 'contextVersion'
  | 'username'
  | 'lifecycle'
  | 'resourceProgress'
  | 'resourceUnsaved'
  | 'pending'
  | 'error'
>;

type CloudConfirmation = { confirmed: true; revision: string; current_password?: string };

export interface CloudDataSource {
  subscribe?: (receive: (state: CloudState) => void) => () => void;
  refresh(signal: AbortSignal): Promise<CloudState>;
  submit(
    context: string,
    action: ResourceAction,
    body: CloudConfirmation,
    signal: AbortSignal,
  ): Promise<unknown>;
}

export function CloudData({ api }: { api: HomeAPI }) {
  const source = useMemo<CloudDataSource>(
    () => ({
      subscribe: (receive) => api.subscribe(receive),
      refresh: () => api.refreshComputer(),
      submit: (context, action, body) => privacyRequest(api, context, action, body),
    }),
    [api],
  );
  return <CloudDataPanel source={source} />;
}

export function CloudDataPanel({
  source,
  web = false,
}: {
  source: CloudDataSource;
  web?: boolean;
}) {
  const label = resourceLabels();
  const [state, setState] = useState<CloudState>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const reading = useRef(false);
  const progress = state?.resourceProgress;
  const lifecycle = state?.lifecycle;
  const waiting =
    !!(progress && !['failed', 'succeeded', 'blocked'].includes(progress.status)) ||
    [lifecycle?.computer, lifecycle?.filesystem].some(
      (value) => value === 'closing' || value === 'opening',
    );
  const receive = useCallback((next: CloudState) => {
    setState((previous) =>
      previous && (previous.revision ?? 0) > (next.revision ?? 0) ? previous : next,
    );
  }, []);
  const refresh = useCallback(async () => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || reading.current) return;
    reading.current = true;
    setRefreshing(true);
    try {
      const next = await source.refresh(signal);
      if (signal.aborted) return;
      receive(next);
      setError('');
    } catch (e) {
      if (!signal.aborted) setError(e instanceof PrivacyError ? e.message : t('unknown'));
    } finally {
      if (!signal.aborted) {
        reading.current = false;
        setRefreshing(false);
      }
    }
  }, [source, receive]);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    reading.current = false;
    const unsubscribe = source.subscribe?.(receive);
    void refresh();
    return () => {
      controller.abort();
      unsubscribe?.();
    };
  }, [source, receive, refresh]);
  useEffect(() => {
    if (!waiting || lifecycle?.filesystem === 'blocked') return;
    let delay = 3500,
      disposed = false;
    const poll = async () => {
      await refresh();
      delay = Math.min(30000, delay * 1.4);
      if (!disposed) timer = setTimeout(poll, delay);
    };
    let timer = setTimeout(poll, delay);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [refresh, waiting, progress?.id, lifecycle?.filesystem]);
  const submit = async (context: string, action: ResourceAction, body: CloudConfirmation) => {
    const { signal } = lifetime.current!;
    setBusy(true);
    try {
      await source.submit(context, action, body, signal);
    } finally {
      if (!signal.aborted) {
        await refresh();
        if (!signal.aborted) setBusy(false);
      }
    }
  };
  return (
    <div className={styles.panel} data-web={web || undefined}>
      <header>
        <span>
          {web && <strong>{t('resourceStatus')}</strong>}
          {state?.username}
        </span>
        <button
          type="button"
          disabled={refreshing || busy}
          aria-label={t('check')}
          aria-busy={refreshing}
          title={t('check')}
          onClick={() => void refresh()}
        >
          {web ? <Icon name="refresh" /> : t('check')}
        </button>
      </header>
      {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
      {!state ? (
        !error && <p>{common('connecting')}</p>
      ) : state.binding !== 'matched' || !state.contextVersion ? (
        <p>{t('needHome')}</p>
      ) : !lifecycle ? (
        <p>{t('noPreview')}</p>
      ) : (
        <>
          <dl>
            <div>
              <dt>
                {web && <Icon name="monitor" />}
                {t('computer')}
              </dt>
              <dd data-state={lifecycle.computer}>{label(lifecycle.computer)}</dd>
            </div>
            <div>
              <dt>
                {web && <Icon name="lucide-folder" />}
                {t('filesystem')}
              </dt>
              <dd data-state={lifecycle.filesystem}>{label(lifecycle.filesystem)}</dd>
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
            web={web}
            key={state.contextVersion}
            submit={submit}
            busy={busy}
            state={state}
            disabled={!!error || !!state.error || !!state.pending || waiting || refreshing}
          />
        </>
      )}
    </div>
  );
}

function focusReview(node: HTMLHeadingElement | null) {
  node?.focus();
}

function ResourceChoices({
  web,
  submit: change,
  busy,
  state,
  disabled,
}: {
  web: boolean;
  submit: (context: string, action: ResourceAction, body: CloudConfirmation) => Promise<void>;
  busy: boolean;
  state: CloudState;
  disabled: boolean;
}) {
  const label = resourceLabels();
  const lifecycle = state.lifecycle!;
  const [selection, select] = useState<{ action: ResourceAction; revision: string }>();
  const returnTo = useRef<ResourceAction | null>(null);
  const [password, setPassword] = useState('');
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
      confirmed: true as const,
      revision: lifecycle.revision,
      ...(needsPassword ? { current_password: password } : {}),
    };
    setPassword('');
    setMessage('');
    try {
      await change(state.contextVersion, action, body);
      select(undefined);
    } catch (error) {
      if (!(error instanceof PrivacyError && error.code === 'verification_failed'))
        select(undefined);
      setMessage(error instanceof PrivacyError ? error.message : t('unknown'));
    }
  };
  return (
    <>
      {message && <p role="alert">{message}</p>}

      {selected && impact ? (
        <section className={styles.review}>
          <h3 tabIndex={web ? -1 : undefined} ref={web ? focusReview : undefined}>
            {selected[1]}
          </h3>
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
                if (web) returnTo.current = selected[0];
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
          {web && choices.length > 0 && <h3>{t('manageResources')}</h3>}
          {choices.some(([key]) => key.startsWith('close_')) && (
            <>
              {!web && <h3>{t('keepFiles')}</h3>}
              <p>{t('retained')}</p>
            </>
          )}
          {!choices.length && !disabled && <p>{t('noPreview')}</p>}
          {choices.map(([action, title, description]) => (
            <section key={action} className={styles.choice}>
              {!web && <p>{description}</p>}
              <button
                data-action={action}
                ref={(button) => {
                  if (button && !button.disabled && returnTo.current === action) {
                    returnTo.current = null;
                    button.focus();
                  }
                }}
                disabled={disabled || busy}
                onClick={() => {
                  setPassword('');
                  setMessage('');
                  select({ action, revision: lifecycle.revision });
                }}
              >
                {web ? (
                  <>
                    <span>
                      <strong>{title}</strong>
                      <small>{description}</small>
                    </span>
                    <Icon name="chat-chevron-right" />
                  </>
                ) : (
                  title
                )}
              </button>
            </section>
          ))}
        </>
      )}
    </>
  );
}
