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
} from 'react';
import type { ApprovalSlot } from '../../shared/components/chat-host';
import { createPortal } from 'react-dom';
import { Dialog } from '../../shared/components/dialog';
import { PermissionIcon } from '../../shared/icons/permission';
import { permissionChoices } from '../../shared/lib/permissions';
import type { AppModel } from '../models/app';
import type { PermissionMode, ToolApprovalView } from '../../../shared/security';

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mode = app.permissionMode;
  useLayoutEffect(() => {
    const element = menu.current!;
    if (!open) {
      if (element.matches(':popover-open')) element.hidePopover();
      return;
    }
    setError('');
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
    if (!app.snapshot || busy) return;
    if (nextMode === mode) {
      close();
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (approval) {
        if (!approval.livePermissionMode || !app.api.setToolApprovalMode)
          throw new Error(t('permissionsUnavailable'));
        await app.api.setToolApprovalMode(approval.id, nextMode);
        app.applySnapshot(await app.api.snapshot());
      } else {
        app.applySnapshot(
          await app.api.save({ ...app.snapshot.settings, permissionMode: nextMode }),
        );
      }
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('couldntApplyPermissions'));
    } finally {
      setBusy(false);
    }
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
          disabled={busy || !app.snapshot?.settings.hasToken}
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
        {busy
          ? t('switching')
          : approval
            ? approval.allowOnFullAccess && mode === 'supervised'
              ? t('fullAccessAllowsCurrent')
              : t('theNewSettingAppliesToQueued')
            : t('restartInterruptsTasks')}
      </div>
      {error && (
        <p role="alert" className={styles.menuError}>
          {error}
        </p>
      )}
    </div>
  );
}

type ApprovalAction = 'allow' | 'allow-turn' | 'deny';

function logApproval(entry: object) {
  console.info(`[approval-ui] ${JSON.stringify(entry)}`);
}

export function ToolApprovalDialog({
  app,
  slot,
  request,
  setRequest,
}: {
  app: AppModel;
  slot?: ApprovalSlot | null;
  request: ToolApprovalView | null;
  setRequest: React.Dispatch<React.SetStateAction<ToolApprovalView | null>>;
}) {
  const target = request?.conversation;
  const inline =
    slot &&
    target &&
    !request?.focusDialog &&
    app.view === 'chat' &&
    !app.subagentSettingsOpen &&
    !app.settingsRoute &&
    target.endpoint === app.snapshot?.settings.endpoint &&
    target.sceneId === app.snapshot?.chatScene?.scene_id &&
    target.sceneId === slot.node.dataset.scene
      ? slot
      : null;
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
  const [collapsed, setCollapsed] = useState<string>();
  const id = request?.id;
  const turnChoice = request?.canAllowTurn &&
    request.scope !== 'turn' && {
      label: t(request.taskId ? 'allowComputerTask' : 'allowComputerTurn'),
      description: t(request.taskId ? 'computerTaskScope' : 'computerTurnScope'),
      receipt: t(request.taskId ? 'computerTaskAllowed' : 'computerTurnAllowed'),
    };
  const minimized = !!id && collapsed === id;
  const closeMenu = useCallback(() => {
    setSettings((current) => (current?.id === id ? undefined : current));
    if (requestId.current === id) manageButton.current?.focus();
  }, [id]);
  useLayoutEffect(() => {
    if (!id || minimized) return;
    if (inline) inline.node.scrollIntoView({ block: 'nearest' });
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
    const after = inline?.node.dataset.after;
    const epoch = inline?.node.dataset.epoch ?? '';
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
      await app.api.answerToolApproval(id, action === 'allow-turn' ? action : allowed);
      if (inline && target && request && !request.command && after) {
        inline.remember({
          id,
          scene: target.sceneId,
          epoch,
          after,
          card: (
            <details className={styles.receipt} data-approved={allowed}>
              <summary>
                <strong>
                  {action === 'allow-turn' && turnChoice
                    ? turnChoice.receipt
                    : t(allowed ? 'requestAllowed' : 'requestDenied')}
                </strong>
                <span>{request.message}</span>
                <small>{commonText('viewDetails')}</small>
              </summary>
              <pre className={styles.request}>{request.detail}</pre>
            </details>
          ),
        });
      }
      logApproval({ event: 'answer-acknowledged', id });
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
  if (minimized)
    return (
      <button type="button" className={styles.resume} onClick={() => setCollapsed(undefined)}>
        <PermissionIcon />
        {t('approvalWaiting')}
      </button>
    );
  // Native buttons activate on Space keyup. A new request needs fresh button press state.
  const deviceSettings = Boolean(
    (inline || turnChoice) && request?.livePermissionMode && app.api.setToolApprovalMode,
  );
  const allowButton = (
    <button
      type="button"
      ref={attachAllowButton}
      className="primary"
      aria-disabled={busy}
      data-approval-action="allow"
      onClick={(event) => void answer('allow', event)}
    >
      {request?.scope === 'turn' ? commonText('allowThisTurn') : commonText('allowOnce')}
    </button>
  );
  const turnButton = turnChoice && (
    <button
      type="button"
      aria-disabled={busy}
      aria-describedby="tool-approval-scope"
      data-approval-action="allow-turn"
      onClick={(event) => void answer('allow-turn', event)}
    >
      {turnChoice.label}
    </button>
  );
  const card = (
    <>
      <header className={styles.header}>
        <span className={styles.headerIcon}>{!inline && <PermissionIcon />}</span>
        <div>
          <h2 id="tool-approval-title">{t('thisActionNeedsYourPermission')}</h2>
          <p>
            {request?.title}
            {!turnChoice && (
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
              if (!busy) setCollapsed(id);
            }}
          >
            ×
          </button>
        )}
      </header>
      <div className={styles.body}>
        {request?.scopeChanged && <p role="alert">{commonText('approvalChanged')}</p>}
        {(request?.taskId || request?.sceneId) && (
          <p className={styles.note}>
            {t('approvalTask')} · {request.taskTitle || request.taskId || request.sceneId}
          </p>
        )}
        {!inline && <strong className={styles.action}>{request?.message}</strong>}
        {request?.preview ? (
          <div className={styles.preview}>
            <pre dir="ltr" className={styles.request}>
              {request.preview}
            </pre>
            <details key={id}>
              <summary>{t('approvalParameters')}</summary>
              <pre className={styles.request}>{request.detail}</pre>
            </details>
          </div>
        ) : inline && request?.command ? (
          <div className={styles.command}>
            <div>
              {request.isolation
                ?.trim()
                .split(' · ')
                .map((label) => (
                  <small key={label}>{label}</small>
                ))}
            </div>
            <pre dir="ltr">{request.command}</pre>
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
            <details>
              <summary>{t('approvalParameters')}</summary>
              <pre className={styles.request}>{request.detail}</pre>
            </details>
          </div>
        ) : (
          <pre className={styles.request}>{request?.detail}</pre>
        )}
        {!inline && !turnChoice && <p className={styles.note}>{t('approvalWaitForever')}</p>}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </div>
      <footer className={styles.footer}>
        {turnChoice && (
          <p className={styles.turnScope} id="tool-approval-scope">
            {turnChoice.description}
          </p>
        )}
        {inline && allowButton}
        {inline && turnButton}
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
            {deviceSettings ? t('devicePermissions') : t('changePermissions')}
          </button>
        )}
        <button
          type="button"
          aria-disabled={busy}
          data-approval-action="deny"
          onClick={(event) => void answer('deny', event)}
        >
          {commonText('deny')}
        </button>
        {!inline && turnButton}
        {!inline && allowButton}
        {inline && !turnChoice && <p className={styles.note}>{t('approvalWaitForever')}</p>}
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
        {request?.message && <p className={styles.approvalIntro}>{request.message}</p>}
        <div className={styles.approvalCard}>{card}</div>
      </section>,
      inline.node,
    );
  return (
    <Dialog
      key={id}
      id="tool-approval-dialog"
      open={Boolean(id)}
      busy={busy}
      dismissOnBackdrop={false}
      onClose={() => setCollapsed(id)}
      onKeyDownCapture={guardActivation}
      className={styles.dialog}
      aria-labelledby="tool-approval-title"
    >
      {card}
    </Dialog>
  );
}
