import { t as deviceName } from '../../shared/locales/device-names';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import logo from '../../../../resources/branding/logo.png';
import logoWhite from '../../../../resources/branding/logo-white.png';
import { AllowOptions, DeclineButton } from './allow-options';
import { AppChoice, GrantTarget, appLimit } from './app-grant';
import {
  desktopActions,
  type SiteRule,
  type NativeResult,
  type NativeStep,
} from '../../../shared/devices';
import type { ToolApprovalView } from '../../../shared/security';
import type { AppModel } from '../models/app';
import { t } from '../../locales/app';
import styles from '../../shared/components/permissions.module.scss';
import card from './recording-card.module.scss';

export function NativeCard({
  api,
  request,
  native,
  deny,
}: {
  api: AppModel['api'];
  request: ToolApprovalView;
  native: NonNullable<ToolApprovalView['native']>;
  deny: () => void;
}) {
  const [state, setState] = useState<NativeResult | { state: 'busy' | 'running' }>({
    state: 'initial',
  });
  const [key, select] = useState('');
  const [date, setDate] = useState('');
  const [selected, setSelected] = useState('');
  const pending = useRef(false);
  const opened = useRef<Promise<NativeResult> | undefined>(undefined);
  const { action } = native;
  const [rule, setRule] = useState<SiteRule>(native.savedRule ?? 'ask');
  const copy = action === 'systemCopy';
  const capability = copy ? native.source : desktopActions[action];
  const control = capability === 'inputControl';
  const capture = capability === 'screenCapture';
  const reminders = action === 'remindersDay';
  const contact = action === 'contactEmail';
  const editor = action === 'typeText' || action === 'clickEditor';
  const calendar = action === 'calendarDay' || reminders;
  const item = action === 'selectedMail' || action === 'selectedNote';
  const photo = action === 'pickPhoto';
  const picker = copy || photo || contact;
  const only = native.permissionOnly;
  const eligible =
    !!native.grants &&
    !only &&
    ((picker && state.state === 'initial') || ((item || calendar) && state.state === 'ready'));
  const current = state.state === 'ready' ? state.targets.find((v) => v.key === key) : undefined;
  const match = picker
    ? native.savedRule
    : current?.rules?.find((entry) => entry.day === (calendar ? date : undefined))?.rule;
  const split = eligible && !match;
  const canSubmit = picker || (!!key && (!calendar || !!date));
  const source = {
    inputControl: deviceName('inputControl'),
    screenCapture: deviceName('screenCapture'),
    calendar: deviceName('calendar'),
    reminders: deviceName('reminders'),
    contacts: deviceName('contacts'),
    mail: deviceName('mail'),
    notes: deviceName('notes'),
    photos: deviceName('photos'),
  }[capability];
  const region = action === 'captureRegion';
  const directCapture = region || action === 'captureDesktop';
  const phase = state.state;
  const running = phase === 'running' || phase === 'manual';
  const settings = phase === 'waiting' || phase === 'denied';
  const call = (step: NativeStep) => api.nativeDeviceStep!(request.id, step);
  async function run(step: NativeStep) {
    if (pending.current) return;
    pending.current = true;
    setState({ state: step.kind === 'apply' || directCapture ? 'running' : 'busy' });
    try {
      if (step.kind === 'check') await opened.current;
      let reply = await call(step);
      if (reply.state === 'manual') {
        setState(reply);
        reply = await call({ kind: 'waitForFocus' });
      }
      if (directCapture && reply.state === 'ready')
        reply = await call({ kind: 'apply', key: reply.targets[0].key });
      if (reply.state === 'ready' && step.kind !== 'back') select(item ? reply.targets[0].key : '');
      setState(reply);
    } catch {
      setState({ state: 'unavailable' });
    } finally {
      pending.current = false;
    }
  }
  function apply() {
    if (picker) return void run({ kind: 'list' });
    if (!current) return;
    setSelected(current.label);
    void run({ kind: 'apply', key, date: calendar ? date : undefined });
  }
  function settingsPage() {
    if (pending.current || phase !== 'denied') return;
    setState({ state: 'waiting' });
    const opening = call({ kind: 'settings' });
    opened.current = opening;
    void opening.then(
      (result) => {
        if (result.state !== 'waiting') setState(result);
      },
      () => setState({ state: 'unavailable' }),
    );
  }
  const check = useEffectEvent(() => {
    if (phase === 'waiting') void run({ kind: 'check' });
  });
  useEffect(() => {
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  const title = {
    systemCopy: t('appCopy', { source }),
    captureWindow: t('captureWindow'),
    captureDesktop: t('captureDesktop'),
    captureRegion: t('captureRegion'),
    scrollUp: t('scrollUp'),
    scrollDown: t('scrollDown'),
    pageUp: t('pageUp'),
    pageDown: t('pageDown'),
    clickEditor: t('clickEditor'),
    typeText: t('typeText'),
    selectedMail: t('selectedMail'),
    selectedNote: t('selectedNote'),
    pickPhoto: t('pickPhoto'),
    contactEmail: t('contactEmail'),
    remindersDay: t('remindersDay'),
    calendarDay: t('calendarDay'),
  }[action];
  const alternative = {
    inputControl: t('controlAlternative'),
    screenCapture: t('captureAlternative'),
    calendar: t('calendarAlternative'),
    reminders: t('remindersAlternative'),
    contacts: t('contactAlternative'),
    photos: t('photoAlternative'),
    mail: t('itemAlternative'),
    notes: t('itemAlternative'),
  }[capability];
  const range = copy
    ? t('appCopyLimit')
    : capability === 'inputControl'
      ? editor
        ? t('editorScope')
        : t('controlScope')
      : capability === 'screenCapture'
        ? region
          ? t('regionScope')
          : action === 'captureDesktop'
            ? t('desktopScope')
            : t('windowScope')
        : appLimit(capability);
  const status = {
    initial: title,
    review: t('siteAllow'),
    blocked: t('appBlocked'),
    ready: title,
    done: title,
    busy: t('mediaChecking'),
    waiting: t('mediaWait'),
    denied: item ? t('automationDenied') : reminders ? t('remindersDenied') : t('calendarDenied'),
    unknown: t('mediaUnknown'),
    restricted: t('mediaRestricted'),
    paused: t('controlPaused'),
    noWindows: editor ? t('noEditorWindow') : t('noDocumentWindow'),
    unavailable: item ? t('itemChanged') : alternative,
    manual: t('controlWaiting'),
    running: control ? t('controlActivating') : capture ? t('captureBusy') : t('mediaChecking'),
  }[phase];
  const choice = reminders ? t('chooseList') : calendar ? t('chooseCalendar') : t('chooseTarget');
  return (
    <>
      <div className={styles.body}>
        <div className={card.identity}>
          <img className="town-logo-light" src={logo} alt="" width={24} height={24} />
          <img className="town-logo-dark" src={logoWhite} alt="" width={24} height={24} />
          <div>
            <strong role="status">{status}</strong>
            <p>
              <bdi>{native.appName}</bdi> · {source}
              {native.grants && native.being && (
                <>
                  {' '}
                  · <bdi>{t('appScopeOwner', { being: native.being })}</bdi>
                </>
              )}
            </p>
          </div>
        </div>
        <dl className={card.scope}>
          <dt>{t('mediaTask')}</dt>
          <dd>
            <bdi>{request.message}</bdi>
          </dd>
          {(calendar || item) && (
            <>
              <dt>{t('mediaSystem')}</dt>
              <dd>
                {item
                  ? t('automationScope', { source })
                  : reminders
                    ? t('remindersSystem')
                    : t('calendarSystem')}
              </dd>
            </>
          )}
          <dt>{state.state === 'review' ? title : t('mediaRange')}</dt>
          <dd>{state.state === 'review' ? <GrantTarget scope={state.scope} /> : range}</dd>
          {item && state.state === 'ready' && (
            <>
              <dt>{t('itemChosen')}</dt>
              <dd>
                <bdi>{state.targets[0].label}</bdi>
              </dd>
            </>
          )}
          {native.action === 'clickEditor' && (
            <>
              <dt>{t('clickPosition')}</dt>
              <dd>
                {t('editorPoint', { x: String(native.xPercent), y: String(native.yPercent) })}
              </dd>
            </>
          )}
          {native.action === 'typeText' && (
            <>
              <dt>{t('insertContent')}</dt>
              <dd>
                <bdi>{native.text}</bdi>
              </dd>
            </>
          )}
          {running && selected && (
            <>
              <dt>{item ? t('itemChosen') : t('targetWindow')}</dt>
              <dd>
                <bdi>{selected}</bdi>
              </dd>
            </>
          )}
        </dl>
        {!item && state.state === 'ready' && (
          <div className={card.choices}>
            <label>
              {choice}
              <select value={key} onChange={(event) => select(event.target.value)}>
                <option value="" disabled>
                  {choice}
                </option>
                {state.targets.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {key && <bdi>{state.targets.find((v) => v.key === key)?.label}</bdi>}
            {calendar && (
              <label>
                {t('calendarDate', { zone: state.zone ?? '' })}
                <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
              </label>
            )}
          </div>
        )}
        {only && phase === 'initial' && (
          <div className={card.choices}>
            <p>{t('appOnly')}</p>
            <AppChoice value={rule} onChange={setRule} existing={!!native.savedRule} />
          </div>
        )}
        {state.state === 'review' && <p className={styles.note}>{t('appRemember')}</p>}
        {(state.state === 'review' || state.state === 'initial') && state.failed && (
          <p role="alert">{t('appSaveFailed')}</p>
        )}
        {eligible && match && (
          <p role="status" className={styles.note}>
            {match === 'deny' ? t('appBlocked') : t('appReused')}
          </p>
        )}
        {action === 'typeText' && <p className={styles.note}>{t('insertScope')}</p>}
        {settings && (
          <p className={styles.note}>
            {item
              ? t('automationPath', { source, app: native.appName })
              : t('mediaPath', { source })}
          </p>
        )}
        {phase !== 'review' && (item || (calendar && phase !== 'unavailable')) && (
          <p className={styles.note}>{alternative}</p>
        )}
      </div>
      <footer className={styles.footer}>
        <DeclineButton
          intent={only || phase === 'review' ? 'cancel' : running ? 'stop' : 'deny'}
          onClick={deny}
        />
        {only && phase === 'initial' && (
          <button
            type="button"
            className="primary"
            onClick={() => void run({ kind: 'configure', rule })}
          >
            {t('appSetting')}
          </button>
        )}
        {state.state === 'review' && (
          <>
            <button type="button" onClick={() => void run({ kind: 'back', token: state.token })}>
              {t('back')}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => void run({ kind: 'confirm', token: state.token })}
            >
              {t('confirmGrant')}
            </button>
          </>
        )}
        {running && control && (
          <button type="button" onClick={() => void call({ kind: 'pause' }).catch(() => {})}>
            {t('controlPause')}
          </button>
        )}
        {!split &&
          !only &&
          (phase === 'initial' ||
            phase === 'paused' ||
            (item && (phase === 'ready' || phase === 'unavailable'))) && (
            <button
              type="button"
              data-approval-action={picker ? 'allow' : undefined}
              className={phase === 'ready' ? undefined : 'primary'}
              onClick={() => void run({ kind: 'list' })}
            >
              {copy
                ? t('appUse')
                : item
                  ? t('itemReview')
                  : region
                    ? t('selectRegion')
                    : directCapture
                      ? t('captureNow')
                      : contact || photo
                        ? title
                        : reminders
                          ? t('remindersList')
                          : calendar
                            ? t('calendarList')
                            : choice}
            </button>
          )}
        {split ? (
          <AllowOptions
            busy={!canSubmit}
            once={apply}
            always={() =>
              void run({
                kind: 'review',
                key: picker ? undefined : key,
                date: calendar ? date : undefined,
              })
            }
          />
        ) : (
          phase === 'ready' && (
            <button
              type="button"
              className="primary"
              disabled={!canSubmit || match === 'deny'}
              onClick={apply}
            >
              {eligible
                ? t('appUse')
                : item
                  ? t('itemRead')
                  : capture
                    ? t('captureNow')
                    : editor
                      ? title
                      : t('nativeOnce')}
            </button>
          )
        )}
        {phase === 'denied' && (
          <button type="button" className="primary" onClick={settingsPage}>
            {t('mediaOpen')}
          </button>
        )}
        {(phase === 'unknown' || phase === 'noWindows') && (
          <button
            type="button"
            className="primary"
            onClick={() => void run({ kind: phase === 'noWindows' ? 'list' : 'check' })}
          >
            {t('mediaRetry')}
          </button>
        )}
      </footer>
    </>
  );
}
