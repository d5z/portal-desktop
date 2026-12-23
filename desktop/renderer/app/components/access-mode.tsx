import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { DeviceNotices } from '../../shared/components/device-permission-notice';
import type { AccessMode, StopReport } from '../../../shared/security';
import { t } from '../../locales/app';
import { t as common } from '../../shared/locales/common';
import { Dialog } from '../../shared/components/dialog';
import { useModel } from '../../shared/hooks/use-model';
import type { AppModel } from '../models/app';
import styles from './access-mode.module.scss';

type Change = { current: AccessMode; approval?: string };
interface ModeState {
  current?: AccessMode;
  busy: boolean;
  unavailable: boolean;
  change(full: boolean, approval?: string): void;
}
const Mode = createContext<ModeState | null>(null);

export function stopFeedback(notice: string, report?: StopReport | void) {
  return [
    notice,
    report?.stopped && t('stoppedCommands', { count: String(report.stopped) }),
    report?.unconfirmed && t('uncertainCommands', { count: String(report.unconfirmed) }),
  ]
    .filter(Boolean)
    .join(' ');
}

export function AccessModeProvider({ model, children }: { model: AppModel; children: ReactNode }) {
  const app = useModel(model);
  const { api, snapshot } = app;
  const openPermissions = useCallback(() => app.openLocalPermissions(), [app]);
  const identity =
    snapshot?.settings.hasToken && snapshot.portal.pid
      ? JSON.stringify([
          snapshot.deliveryScope,
          snapshot.settings.endpoint,
          snapshot.settings.being,
          snapshot.portal.pid,
        ])
      : '';
  const [state, setState] = useState<{ identity: string; current?: AccessMode }>();
  const [confirmation, confirm] = useState<Change>();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [feedback, setFeedback] = useState<{ identity: string; restored?: StopReport }>();
  const current = identity && state?.identity === identity ? state.current : undefined;
  const phase = snapshot?.portal.phase;
  useEffect(() => {
    if (!identity || !api.accessMode) return;
    let sequence = 0;
    const load = () => {
      const id = ++sequence;
      void api.accessMode!()
        .then((value) => {
          if (id === sequence) setState({ identity, current: value });
        })
        .catch(() => {
          if (id === sequence) setState({ identity });
        });
    };
    const off = api.onAccessModeChanged?.(load);
    load();
    return () => {
      sequence++;
      off?.();
    };
  }, [api, identity, phase]);
  const pending =
    confirmation &&
    current &&
    !current.full &&
    confirmation.current.scope === current.scope &&
    confirmation.current.revision === current.revision
      ? confirmation
      : undefined;
  useEffect(() => {
    if (!confirmation?.approval) return;
    return api.onToolApproval?.((view) => {
      if (view?.id !== confirmation.approval) confirm(undefined);
    });
  }, [api, confirmation]);

  async function save({ current: before, approval }: Change) {
    if (saving.current || !api.changeAccessMode) return;
    saving.current = true;
    setBusy(true);
    try {
      const next = await api.changeAccessMode(
        before.scope,
        before.revision,
        !before.full,
        approval,
      );
      setState({ identity, current: next });
      setFeedback(next.full ? undefined : { identity, restored: next });
    } catch (error) {
      console.error('[access-mode] change failed', error);
      setFeedback({ identity });
      const latest = await api.accessMode?.().catch(() => undefined);
      setState({ identity, current: latest });
    } finally {
      confirm(undefined);
      setBusy(false);
      saving.current = false;
    }
  }
  function change(full: boolean, approval?: string) {
    if (!current || current.full === full || saving.current) return;
    if (full) confirm({ current, approval });
    else void save({ current, approval });
  }
  return (
    <Mode.Provider
      value={{
        current,
        change,
        busy,
        unavailable: !!identity && state?.identity === identity && !current,
      }}
    >
      <DeviceNotices scope={identity} subscribe={api.onDeviceNotice} open={openPermissions}>
        {children}
      </DeviceNotices>
      <Dialog
        open={!!pending}
        id="access-mode-confirm"
        busy={busy}
        onClose={() => confirm(undefined)}
        aria-labelledby="access-risk-title"
        aria-describedby="access-risk-body"
        className={styles.dialog}
      >
        <h2 id="access-risk-title">
          {t('fullRiskTitle', { being: pending?.current.being ?? '' })}
        </h2>
        <div id="access-risk-body">
          <p>{t('fullRisk')}</p>
          <p>
            <strong>{t('fullDuration')}</strong>
          </p>
        </div>
        <footer>
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => confirm(undefined)}
          >
            {common('cancel')}
          </button>
          <button
            className="primary"
            data-access="enable"
            type="button"
            disabled={busy}
            onClick={() => pending && void save(pending)}
          >
            {t('enableFull')}
          </button>
        </footer>
      </Dialog>
      <Dialog
        open={feedback?.identity === identity}
        className={styles.dialog}
        aria-label={t('accessMode')}
        onClose={() => setFeedback(undefined)}
      >
        <p role="status">
          {feedback?.restored
            ? stopFeedback(t('standardRestored'), feedback.restored)
            : t('accessSaveFailed')}
        </p>
        <footer>
          <button className="secondary" type="button" onClick={() => setFeedback(undefined)}>
            {common('close')}
          </button>
        </footer>
      </Dialog>
    </Mode.Provider>
  );
}

export function AccessSettings() {
  const mode = useContext(Mode);
  if (!mode?.current)
    return mode?.unavailable ? <p role="alert">{t('accessUnavailable')}</p> : null;
  const { current, change, busy } = mode;
  return (
    <fieldset className={styles.settings} disabled={busy}>
      <legend>{t('accessMode')}</legend>
      {[false, true].map((full) => (
        <label key={String(full)}>
          <input
            type="radio"
            name="access-mode"
            value={full ? 'full' : 'standard'}
            checked={current.full === full}
            onChange={() => change(full)}
          />
          <span>
            {full ? t('fullAccess') : t('standardRecommended')}
            <small>{full ? t('fullHelp') : t('standardHelp')}</small>
          </span>
        </label>
      ))}
      {current.full && <p role="status">{t('fullRules')}</p>}
    </fieldset>
  );
}

export function ApprovalAccess({ id }: { id: string }) {
  const mode = useContext(Mode);
  if (!mode?.current) return null;
  return (
    <select
      className={styles.picker}
      disabled={mode.busy}
      aria-label={t('accessMode')}
      value={mode.current.full ? 'full' : 'standard'}
      onChange={(event) => mode.change(event.target.value === 'full', id)}
    >
      <option value="standard">{t('standardAccess')}</option>
      <option value="full">{t('fullAccess')}</option>
    </select>
  );
}

export function FullAccessStatus() {
  const mode = useContext(Mode);
  if (!mode?.current?.full) return null;
  return (
    <div className={styles.status} role="status">
      <strong>{t('fullAccess')}</strong>
      <span>{t('fullScope', { being: mode.current.being })}</span>
      <button
        type="button"
        disabled={mode.busy}
        data-access="restore"
        onClick={() => mode.change(false)}
      >
        {t('restoreStandard')}
      </button>
    </div>
  );
}
