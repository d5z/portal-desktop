import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import styles from '../../shared/components/permissions.module.scss';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from '../../shared/components/dialog';
import { PermissionIcon } from '../../shared/icons/permission';
import { PermissionRecovery } from '../../shared/components/permission-picker';
import { permissionChoices } from '../../shared/lib/permissions';
import type { AppModel } from '../models/app';
import {
  computerTool,
  workTool,
  type AccessDuration,
  type PermissionMode,
  type ToolApprovalView,
} from '../../../shared/security';

export function PermissionSettings({
  app,
  approval,
  close = app.closePermissionSettings,
  anchor: menuAnchor = app.permissionAnchor,
}: {
  app: AppModel;
  approval?: ToolApprovalView;
  close?: () => void;
  anchor?: AppModel['permissionAnchor'];
}) {
  const open = Boolean(approval) || app.permissionSettingsOpen;
  const menu = useRef<HTMLDivElement>(null);
  const busy = app.permissionBusy;
  const mode = app.permissionMode;
  useLayoutEffect(() => {
    const element = menu.current!;
    if (!open) {
      if (element.matches(':popover-open')) element.hidePopover();
      return;
    }
    element.showPopover();
    const position = () => {
      const anchor = menuAnchor ?? { left: 80, top: innerHeight - 100, bottom: innerHeight - 68 };
      const { offsetWidth: width, offsetHeight: height } = element;
      const left = Math.max(8, Math.min(anchor.left, innerWidth - width - 8));
      const top =
        anchor.top - height - 8 >= 8
          ? anchor.top - height - 8
          : Math.max(8, Math.min(anchor.bottom + 8, innerHeight - height - 8));
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      element.style.transformOrigin = `${anchor.left - left}px ${top < anchor.top ? 'bottom' : 'top'}`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    element.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
    const resized = () => close();
    window.addEventListener('resize', resized);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resized);
    };
  }, [open, menuAnchor, close]);
  const apply = async (nextMode: PermissionMode) => {
    if (approval && !approval.livePermissionMode) {
      app.toastError(t('permissionsUnavailable'));
      return;
    }
    if (await app.changePermissionMode(nextMode, approval?.id)) close();
  };
  return (
    <div
      ref={menu}
      popover="auto"
      {...dropdownMenuPopover}
      role="menu"
      aria-label={t('computerAccess')}
      aria-busy={busy}
      className={styles.menu}
      onToggle={(event) => {
        if (event.newState === 'closed' && open) close();
      }}
      onKeyDown={(event) => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
        ];
        if (!items.length) return;
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        items[next].focus();
      }}
    >
      <div className={styles.heading}>{t('runOnThisComputer')}</div>
      {permissionChoices.map((choice) => (
        <button
          key={choice.value}
          type="button"
          role="menuitemradio"
          aria-checked={choice.value === mode}
          tabIndex={choice.value === mode ? 0 : -1}
          data-mode={choice.value}
          disabled={busy || app.permissionFailure?.unverified || !app.hasToken}
          onClick={() => void apply(choice.value)}
        >
          <PermissionIcon mode={choice.value} />
          <span className={styles.copy}>
            <strong>{choice.title}</strong>
            <small>{choice.detail}</small>
          </span>
        </button>
      ))}
      <div className={styles.menuNote} role="status">
        {busy ? t('switching') : t('modeChangeNote')}
      </div>
      {open &&
        (!approval ||
          app.permissionFailure?.unverified ||
          app.permissionFailure?.requestId === approval.id) && (
          <PermissionRecovery message={app.permissionMessage} failure={app.permissionFailure} />
        )}
    </div>
  );
}

type ApprovalAction = AccessDuration | 'allow' | 'allow-turn' | 'deny';

function logApproval(entry: object) {
  console.info(`[approval-ui] ${JSON.stringify(entry)}`);
}

type ApprovalProps = {
  app: AppModel;
  slot: HTMLDivElement | null;
  request: ToolApprovalView | null;
  setRequest: React.Dispatch<React.SetStateAction<ToolApprovalView | null>>;
};

export function ToolApprovalDialog({ toast, ...props }: ApprovalProps & { toast?: ReactNode }) {
  const [modalBody, setModalBody] = useState<HTMLDivElement | null>(null);
  // Mount the existing notice after showModal(), inside the modal's interactive subtree.
  // Replacing or minimizing a card must not start another toast timer.
  return (
    <>
      <ToolApproval {...props} modalBodyRef={setModalBody} />
      {modalBody && props.app.hasPermissionToast ? createPortal(toast, modalBody) : toast}
    </>
  );
}

function ToolApproval({
  app,
  slot,
  request,
  setRequest,
  modalBodyRef,
}: ApprovalProps & { modalBodyRef: (body: HTMLDivElement | null) => void }) {
  const target = request?.conversation;
  const inConversation =
    target &&
    app.chatVisible &&
    !app.subagentSettingsOpen &&
    !app.settingsRoute &&
    target.endpoint === app.snapshot?.settings.endpoint &&
    target.sceneId === app.snapshot?.chatScene?.scene_id;
  const inline = inConversation && target.sceneId === slot?.dataset.scene ? slot : null;
  const mounting =
    target && (app.startup === 'loading' || (inConversation && !inline && app.chatLoading));
  const [settings, setSettings] = useState<{ id: string; anchor: DOMRect }>();
  const manageButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const answering = useRef<string | null>(null);
  const requestId = useRef<string | null>(null);
  const suppressedRepeats = useRef(0);
  const focusDialog = request?.focusDialog === true;
  const attachAllowButton = useCallback(
    (button: HTMLButtonElement | null) => {
      // showModal() reads the native attribute. React's autoFocus prop focuses on mount.
      if (button) button.autofocus = !inline && !focusDialog;
    },
    [focusDialog, inline],
  );
  const [display, setDisplay] = useState<{ id: string; minimized: boolean }>();
  const [selection, setSelection] = useState<{ id: string; value: AccessDuration }>();
  const id = request?.id;
  const turnChoice = request?.canAllowTurn && request.scope !== 'turn';
  // While chat loads, keep the request reachable without opening a transient modal.
  const minimized = display && display.id === id ? display.minimized : mounting;
  const closeMenu = useCallback(() => {
    setSettings((current) => (current?.id === id ? undefined : current));
    if (requestId.current === id) manageButton.current?.focus();
  }, [id]);
  useLayoutEffect(() => {
    if (!id || minimized) return;
    if (inline) inline.scrollIntoView({ block: 'nearest' });
    else if (focusDialog)
      document.getElementById('tool-approval-dialog')?.focus({ preventScroll: true });
    suppressedRepeats.current = 0;
    logApproval({
      event: 'opened',
      id,
      focus: document.activeElement?.getAttribute('data-approval-action') ?? 'other',
    });
    return () => logApproval({ event: 'closed', id, suppressedRepeats: suppressedRepeats.current });
  }, [id, focusDialog, inline, minimized]);
  useEffect(() => {
    let active = true,
      changed = false;
    const receive = (value: ToolApprovalView | null, source: 'push' | 'pending') => {
      requestId.current = value?.id ?? null;
      app.syncPermissionApproval(value?.id);
      if (value) logApproval({ event: 'received', id: value.id, source });
      setRequest(value);
      setBusy(false);
      setError('');
    };
    const off = app.api.onToolApproval?.((value) => {
      changed = true;
      receive(value, 'push');
    });
    void app.api
      .toolApprovalPending?.()
      .then((value) => {
        if (active && !changed) receive(value, 'pending');
      })
      .catch(() => {
        if (active && !changed) logApproval({ event: 'pending-read-failed' });
      });
    return () => {
      active = false;
      off?.();
    };
  }, [app, setRequest]);
  async function answer(action: ApprovalAction, event?: MouseEvent<HTMLButtonElement>) {
    if (!id || busy || answering.current === id) return;
    const allowed = action !== 'deny';
    answering.current = id;
    setBusy(true);
    const input = event
      ? event.detail > 0
        ? 'pointer'
        : 'keyboard-or-assistive'
      : 'dialog-dismiss';
    logApproval({ event: 'submitting', id, action, input, allowed });
    try {
      if (!app.api.answerToolApproval) throw new Error(t('theApprovalChannelIsUnavailable'));
      await app.api.answerToolApproval(
        id,
        action === 'allow' || action === 'deny' ? allowed : action,
      );
      logApproval({ event: 'answer-acknowledged', id });
      if (requestId.current === id) app.syncPermissionApproval();
      setRequest((current) => (current?.id === id ? null : current));
    } catch (e) {
      logApproval({ event: 'answer-failed', id });
      if (requestId.current === id)
        setError(e instanceof Error ? e.message : commonText('approvalFailed'));
    } finally {
      if (answering.current === id) answering.current = null;
      if (!requestId.current || requestId.current === id) setBusy(false);
    }
  }
  function guardActivation(event: KeyboardEvent<HTMLElement>) {
    const activatesButton = event.key === 'Enter' || event.key === ' ';
    if (!activatesButton && !(event.key === 'Escape' && event.repeat)) return;
    if (event.repeat) suppressedRepeats.current++;
    else if (!event.nativeEvent.isComposing && event.keyCode !== 229) return;
    event.preventDefault();
  }
  if (!id) return null;
  if (minimized)
    return (
      <button
        type="button"
        className={styles.resume}
        onClick={() => setDisplay({ id, minimized: false })}
      >
        <PermissionIcon />
        {t('approvalWaiting')}
      </button>
    );
  // Native buttons activate on Space keyup. A new request needs fresh button press state.
  const duration = selection?.id === id ? selection.value : 'task';
  const durations = {
    task: turnChoice && !request.taskId ? t('allowComputerTurn') : t('allowTask'),
    request: t('askRequest'),
    ...(request?.location && { always: t('allowAlways') }),
  };
  const allowAction = request?.location
    ? duration
    : turnChoice && duration === 'task'
      ? 'allow-turn'
      : 'allow';
  const chooseDuration = request?.location || turnChoice;
  const isComputer = request?.tool === computerTool;
  const isWork = request?.tool === workTool;
  const taskLabel =
    request?.taskTitle || (!isComputer && !isWork && (request?.taskId || request?.sceneId));
  const mode = permissionChoices.find((choice) => choice.value === app.permissionMode);
  const allowButton = (
    <button
      type="button"
      ref={attachAllowButton}
      className="primary"
      aria-disabled={busy}
      data-approval-action={allowAction === 'allow-turn' ? allowAction : 'allow'}
      aria-describedby={turnChoice ? 'tool-approval-scope' : undefined}
      onClick={(event) => void answer(allowAction, event)}
    >
      {chooseDuration
        ? durations[duration]
        : request?.scope === 'turn'
          ? commonText('allowThisTurn')
          : commonText('allowOnce')}
    </button>
  );
  const card = (
    <>
      <header className={styles.header}>
        <span className={styles.headerIcon}>{!inline && <PermissionIcon />}</span>
        <div>
          <h2 id="tool-approval-title">{request?.message || t('thisActionNeedsYourPermission')}</h2>
          <p>
            {isWork ? commonText('work') : request?.title}
            {request?.location?.temporaryScope && duration !== 'always' && (
              <>
                {' · '}
                {request.location.temporaryScope === 'turn'
                  ? t('chatRequestDuration')
                  : t('unboundRequestDuration')}
              </>
            )}
            {!request?.location && !turnChoice && (
              <>
                {' · '}
                {request?.scope === 'turn'
                  ? commonText('permissionLastsForThisTurn')
                  : commonText('onlyAppliesToThisCall')}
              </>
            )}
          </p>
        </div>
        {inline ? (
          <span className={styles.pendingBadge}>{t('orbWaiting')}</span>
        ) : (
          <button
            type="button"
            aria-label={commonText('close')}
            aria-disabled={busy}
            title={t('approvalLater')}
            data-approval-action="close"
            onClick={() => {
              if (!busy) setDisplay({ id, minimized: true });
            }}
          >
            ×
          </button>
        )}
      </header>
      <div className={styles.body} ref={inline ? undefined : modalBodyRef}>
        {request?.scopeChanged && <p role="alert">{commonText('approvalChanged')}</p>}
        {taskLabel && !(isWork && request?.preview) && (
          <p className={styles.note}>
            {t('approvalTask')} · {taskLabel}
          </p>
        )}
        {request?.location?.level === 'execute' && <p className={styles.note}>{t('runScope')}</p>}
        {request?.location?.folder && request.location.level !== 'execute' && (
          <p className={styles.note}>{t('appliesToChildren')}</p>
        )}
        {request?.preview ? (
          <div className={styles.preview}>
            {isWork ? (
              <div className={styles.workSummary}>{request.preview}</div>
            ) : (
              <pre dir="ltr" className={styles.request}>
                {request.preview}
              </pre>
            )}
            <details key={id}>
              <summary>{t('approvalParameters')}</summary>
              <pre className={styles.request}>{request.detail}</pre>
            </details>
          </div>
        ) : request?.command ? (
          <div className={styles.command}>
            <div>
              {request.isolation
                ?.trim()
                .split(' · ')
                .map((label) => (
                  <small key={label}>{label}</small>
                ))}
            </div>

            {(request.workspace || request.timeoutSeconds != null) && (
              <p>
                {[
                  request.workspace && t('approvalWorkspace', { path: request.workspace }),
                  request.timeoutSeconds != null &&
                    t('approvalTimeoutSeconds', { seconds: request.timeoutSeconds }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            <details key={id}>
              <summary>{t('approvalParameters')}</summary>
              <pre dir="ltr">{request.command}</pre>
              <pre className={styles.request}>{request.detail}</pre>
            </details>
          </div>
        ) : request?.location || isComputer || isWork ? (
          <details key={id} className={styles.preview}>
            <summary>{t('approvalParameters')}</summary>
            <pre className={styles.request}>{request.detail}</pre>
          </details>
        ) : (
          <pre className={styles.request}>{request?.detail}</pre>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {id && settings?.id !== id && app.permissionFailure?.requestId === id && (
          <PermissionRecovery
            message={app.permissionMessage}
            failure={app.permissionFailure}
            disabled={busy}
          />
        )}
      </div>
      <footer className={styles.footer}>
        {turnChoice && (
          <p className={styles.turnScope} id="tool-approval-scope">
            {duration === 'request'
              ? commonText('onlyAppliesToThisCall')
              : t(request.taskId ? 'computerTaskScope' : 'computerTurnScope')}
          </p>
        )}

        {request?.livePermissionMode && (
          <button
            type="button"
            ref={manageButton}
            className={styles.manage}
            aria-disabled={busy}
            data-approval-action="settings"
            onClick={(event) => {
              if (!id || busy) return;
              logApproval({ event: 'settings-opened', id });
              setSettings({ id, anchor: event.currentTarget.getBoundingClientRect() });
            }}
          >
            <PermissionIcon mode={app.permissionMode} />
            {mode?.title}
            <span aria-hidden="true">⌄</span>
          </button>
        )}
        <div className={isComputer ? styles.computerActions : styles.actions}>
          <button
            type="button"
            aria-disabled={busy}
            data-approval-action="deny"
            onClick={(event) => void answer('deny', event)}
          >
            {commonText('deny')}
          </button>
          {chooseDuration ? (
            <div className={styles.split}>
              {allowButton}
              <label>
                <span aria-hidden="true">⌄</span>
                <select
                  aria-label={t('durationLabel')}
                  disabled={busy}
                  value={duration}
                  onChange={(event) =>
                    setSelection({ id, value: event.target.value as AccessDuration })
                  }
                >
                  {Object.entries(durations).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : (
            allowButton
          )}
        </div>
      </footer>
      {settings && settings.id === id && request && (
        <PermissionSettings
          app={app}
          approval={request}
          close={closeMenu}
          anchor={settings.anchor}
        />
      )}
    </>
  );
  if (inline)
    return createPortal(
      <section
        key={id}
        role="region"
        aria-labelledby="tool-approval-title"
        className={styles.dialog}
        id="tool-approval-dialog"
        aria-busy={busy}
        onKeyDownCapture={guardActivation}
      >
        <div className={styles.approvalCard}>{card}</div>
      </section>,
      inline,
    );
  return (
    <Dialog
      key={id}
      id="tool-approval-dialog"
      open
      busy={busy}
      dismissOnBackdrop={false}
      onClose={() => setDisplay({ id, minimized: true })}
      onKeyDownCapture={guardActivation}
      className={styles.dialog}
      aria-labelledby="tool-approval-title"
    >
      {card}
    </Dialog>
  );
}
