import type { ApprovalSlot } from '../../shared/components/chat-host';
import { createPortal } from 'react-dom';
import { waitingTitle } from '../../shared/components/file-review-context';
import { displayLocalPath } from '../../../shared/files/local';
import { t } from '../../locales/app';
import { workDeletionLabel } from '../../../shared/work/deletion';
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
import { Dialog } from '../../shared/components/dialog';
import { ApprovalAccess } from './access-mode';
import { NativeCard } from './native-card';
import { RecordingCard } from './recording-card';
import { AllowOptions, DeclineButton } from './allow-options';
import { PermissionIcon } from '../../shared/icons/permission';
import type { AppModel } from '../models/app';
import { approvalControls, OPERATION_LABEL_LIMIT } from '../../../shared/security';
import type {
  ToolApprovalView,
  WaitingPermission,
  FileGrantScope,
  FileApprovalItem,
  FileChoice,
  FileSelections,
} from '../../../shared/security';

export function operationTitle(operation: FileGrantScope['operation']) {
  switch (operation) {
    case 'create':
      return t('createInDirectory');
    case 'append':
      return commonText('reviewAppend');
    case 'portal_file_list':
      return commonText('reviewList');
    case 'portal_search':
      return commonText('reviewSearch');
    case 'portal_file_read':
      return commonText('reviewRead');
  }
}

export function PermissionSettings({ app }: { app: AppModel }) {
  const {
    closePermissionSettings: close,
    permissionAnchor: menuAnchor,
    permissionSettingsOpen: open,
  } = app;
  const menu = useRef<HTMLDivElement>(null);
  const [waiting, setWaiting] = useState<WaitingPermission[] | null>();
  const endpoint = app.snapshot?.settings.endpoint;
  useEffect(() => {
    if (!open || !endpoint || !app.api.waitingPermissions) return;
    let active = true;
    app.api.waitingPermissions().then(
      (items) => {
        if (active) setWaiting(items);
      },
      () => {
        if (active) setWaiting(null);
      },
    );
    return () => {
      active = false;
      setWaiting(undefined);
    };
  }, [app, open, endpoint]);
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
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const resized = () => close();
    window.addEventListener('resize', resized);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resized);
    };
  }, [open, menuAnchor, close]);
  return (
    <div
      ref={menu}
      popover="auto"
      {...dropdownMenuPopover}
      role="menu"
      aria-label={t('computerAccess')}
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
      <div className={styles.heading} role="status">
        {waiting === null
          ? t('grantLoadFailed')
          : !waiting && endpoint && app.api.waitingPermissions
            ? commonText('loading')
            : waiting?.length
              ? t('pendingFileAccess')
              : t('noPendingAccess')}
      </div>
      {waiting?.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          onClick={() => {
            if (!app.api.reviewPermission) return;
            close();
            if (item.copy) app.openSubagentTasks([item.task], item.task);
            else
              void app.run(async () => {
                await app.api.reviewPermission!(item.id, item.revision);
              });
          }}
        >
          <span className={styles.copy}>
            <strong>{waitingTitle(item)}</strong>
            <small>
              <bdi>{displayLocalPath(item.target)}</bdi>
              {item.destination && (
                <>
                  {' '}
                  → <bdi>{displayLocalPath(item.destination)}</bdi>
                </>
              )}
            </small>
            <small>{item.task}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

type ApprovalAction =
  | 'allow-turn'
  | 'select-files'
  | 'allow'
  | 'always'
  | 'review-always'
  | 'back'
  | 'deny'
  | 'close'
  | 'dismiss';

function choiceLabel(choice: FileChoice) {
  if (choice === 'always') return commonText('alwaysAllowOperation');
  return choice === 'once' ? t('taskOnly') : t('deny');
}

type AnswerApproval = (
  action: ApprovalAction,
  event: MouseEvent<HTMLButtonElement>,
  selections?: FileSelections,
) => Promise<void>;

function ApprovalFooter({
  request,
  busy,
  answer,
  batch,
}: {
  request: ToolApprovalView;
  busy: boolean;
  answer: AnswerApproval;
  batch?: {
    individual: boolean;
    allChosen: boolean;
    submit(event: MouseEvent<HTMLButtonElement>, common?: FileChoice): void;
  };
}) {
  const removal = request.removal;
  const removeLabel =
    removal?.kind === 'scene'
      ? commonText('removeOneConversation')
      : removal
        ? workDeletionLabel(removal.count)
        : undefined;
  const attachAllowButton = useCallback(
    (button: HTMLButtonElement | null) => {
      // showModal() reads the native attribute. React's autoFocus prop focuses on mount.
      if (button) button.autofocus = !request.focusDialog;
    },
    [request.focusDialog],
  );

  const { kind, accessMode, canSave } = approvalControls(request);
  const choose = (choice: FileChoice) => (event: MouseEvent<HTMLButtonElement>) => {
    if (batch) return batch.submit(event, choice);
    void answer(
      choice === 'once' ? 'allow' : choice === 'always' ? 'review-always' : 'deny',
      event,
    );
  };
  const allowLabel = () => {
    if (removeLabel) return removeLabel;
    switch (request.scope) {
      case 'send':
        return t('confirmSend');
      case 'replacement':
        return t('confirmOverwrite');
      case 'retry':
        return t('confirmWorkRetry');
      case 'impact':
        return t('confirmWorkImpact');
    }
    if (kind === 'task') return t('taskOnly');
    return kind === 'turn' ? t('confirmContinue') : t('allowOnce');
  };

  return (
    <footer className={styles.footer}>
      {request.confirming ? (
        <>
          <button
            type="button"
            aria-disabled={busy}
            data-approval-action="back"
            onClick={(event) => void answer('back', event)}
          >
            {t('back')}
          </button>
          <button
            type="button"
            className="primary"
            aria-disabled={busy}
            data-approval-action="always"
            onClick={(event) => void answer('always', event)}
          >
            {t('confirmGrant')}
          </button>
        </>
      ) : (
        <>
          {accessMode && <ApprovalAccess id={request.id} />}
          {request.resumable && (
            <button
              type="button"
              className={styles.manage}
              aria-disabled={busy}
              data-approval-action="defer"
              onClick={(event) => void answer('close', event)}
            >
              {t('deferApproval')}
            </button>
          )}
          {batch?.individual ? (
            <button
              type="button"
              className="primary"
              disabled={busy || !batch.allChosen}
              onClick={(event) => batch.submit(event)}
            >
              {t('submitPermissions')}
            </button>
          ) : (
            <>
              {request.canAllowTurn && request.scope !== 'turn' && (
                <>
                  <p className={styles.turnScope}>
                    {t(request.taskId ? 'computerTaskScope' : 'computerTurnScope')}
                  </p>
                  <button
                    type="button"
                    aria-disabled={busy}
                    data-approval-action="allow-turn"
                    onClick={(event) => void answer('allow-turn', event)}
                  >
                    {t(request.taskId ? 'allowComputerTask' : 'allowComputerTurn')}
                  </button>
                </>
              )}
              <DeclineButton
                intent={kind === 'confirmation' ? 'cancel' : 'deny'}
                busy={busy}
                onClick={choose('deny')}
              />
              {canSave ? (
                <AllowOptions
                  busy={busy}
                  attach={attachAllowButton}
                  once={choose('once')}
                  always={choose('always')}
                />
              ) : (
                <button
                  type="button"
                  className="primary"
                  aria-disabled={busy}
                  ref={attachAllowButton}
                  data-approval-action="allow"
                  onClick={choose('once')}
                >
                  {allowLabel()}
                </button>
              )}
            </>
          )}
        </>
      )}
    </footer>
  );
}

function BatchReview({
  request,
  items,
  busy,
  error,
  answer,
}: {
  request: ToolApprovalView;
  items: FileApprovalItem[];
  busy: boolean;
  error: string;
  answer: AnswerApproval;
}) {
  const [individual, setIndividual] = useState(request.selections?.individual ?? false);
  const [draft, setDraft] = useState(
    () => new Map(request.selections?.choices.map(({ id, choice }) => [id, choice])),
  );
  const shared = request.workGrant === 'sandbox' && !individual;
  const allChosen = items.every((item) => draft.has(item.id));
  const count = new Set(
    items
      .filter((item) => draft.get(item.id) === 'always')
      .map((item) => JSON.stringify(item.remember)),
  ).size;
  function submit(event: MouseEvent<HTMLButtonElement>, common?: FileChoice) {
    if (busy || (!common && !allChosen)) return;
    const choices = items.map(({ id }) => ({ id, choice: common ?? draft.get(id)! }));
    void answer('select-files', event, { individual, choices });
  }
  return (
    <>
      <div className={styles.body}>
        <strong className={styles.action}>
          {request.confirming
            ? !shared && count > 1
              ? t('confirmGrantCount', { count })
              : t('confirmGrant')
            : request.message}
        </strong>
        {shared ? (
          <>
            <pre className={styles.request}>{request.detail}</pre>
            <p className={styles.note}>
              {request.confirming ? (
                <>
                  <strong>{t('sandboxScope')}</strong> {t('workGrantManage')}
                </>
              ) : (
                t('workGrantIntro')
              )}
            </p>
          </>
        ) : (
          request.confirming && <p className={styles.note}>{t('confirmScope')}</p>
        )}
        {items.map((item) => (
          <div key={item.id} className={styles.batchItem}>
            <strong>{item.message}</strong>
            {request.confirming ? (
              <p>
                {choiceLabel(draft.get(item.id)!)}
                {!shared && draft.get(item.id) === 'always' && item.remember && (
                  <>
                    {' '}
                    · {operationTitle(item.remember.operation)}{' '}
                    <bdi>{displayLocalPath(item.remember.path)}</bdi>
                  </>
                )}
              </p>
            ) : (
              <>
                {!shared && !item.remember && <p className={styles.note}>{t('fileTaskOnly')}</p>}
                {individual && (
                  <select
                    aria-label={item.message}
                    disabled={busy}
                    value={draft.get(item.id) ?? ''}
                    onChange={(event) => {
                      const choice = event.currentTarget.value as FileChoice;
                      setDraft((current) => new Map(current).set(item.id, choice));
                    }}
                  >
                    <option value="" disabled>
                      {t('selectPermission')}
                    </option>
                    <option value="once">{t('taskOnly')}</option>
                    {item.remember && (
                      <option value="always">{commonText('alwaysAllowOperation')}</option>
                    )}
                    <option value="deny">{t('deny')}</option>
                  </select>
                )}
              </>
            )}
            <details>
              <summary>{t('requestDetails')}</summary>
              <pre className={styles.request}>{item.detail}</pre>
            </details>
          </div>
        ))}
        {!request.confirming && (
          <button
            className={styles.toggleBatch}
            type="button"
            disabled={busy}
            onClick={() => setIndividual((value) => !value)}
          >
            {individual ? t('unifiedPermissions') : t('individualPermissions')}
          </button>
        )}
        <p className={styles.note}>{t('approvalResumable')}</p>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </div>
      <ApprovalFooter
        request={request}
        answer={answer}
        busy={busy}
        batch={{ individual, allChosen, submit }}
      />
    </>
  );
}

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
  const [busy, setBusy] = useState(false);
  const [errorKey, setError] = useState<'unavailable' | 'failed'>();
  const error = errorKey
    ? t(errorKey === 'unavailable' ? 'theApprovalChannelIsUnavailable' : 'approvalFailed')
    : '';
  const answering = useRef<string | null>(null);
  const operationLabel = useRef<HTMLInputElement>(null);
  const requestId = useRef<string | null>(null);
  const suppressedRepeats = useRef(0);
  const focusDialog = request?.focusDialog === true;
  const replacement = request?.scope === 'replacement';
  const sending = request?.scope === 'send';
  const [collapsed, setCollapsed] = useState<string>();
  const id = request?.id;
  const minimized = !!id && collapsed === id;
  const canMinimize = request && request.expiresAt === undefined && !request.confirming;
  const turnChoice = request?.canAllowTurn &&
    request.scope !== 'turn' && {
      label: t(request.taskId ? 'allowComputerTask' : 'allowComputerTurn'),
      description: t(request.taskId ? 'computerTaskScope' : 'computerTurnScope'),
      receipt: t(request.taskId ? 'computerTaskAllowed' : 'computerTurnAllowed'),
    };
  const { scope, workGrant, confirming, items } = request ?? {};
  const count = items?.length ?? 1;
  useLayoutEffect(() => {
    if (!id || minimized) return;
    if (focusDialog)
      document.getElementById('tool-approval-dialog')?.focus({ preventScroll: true });
    suppressedRepeats.current = 0;
    logApproval({
      event: 'opened',
      id,
      scope,
      grant: workGrant,
      confirming: !!confirming,
      count,
      focus: document.activeElement?.getAttribute('data-approval-action') ?? 'other',
    });
    return () => logApproval({ event: 'closed', id, suppressedRepeats: suppressedRepeats.current });
  }, [id, focusDialog, scope, workGrant, confirming, count, minimized]);
  useEffect(() => {
    let active = true,
      changed = false;
    const receive = (value: ToolApprovalView | null, source: 'push' | 'pending') => {
      requestId.current = value?.id ?? null;
      if (value) logApproval({ event: 'received', id: value.id, source });
      setRequest(value);
      setBusy(false);
      setError(undefined);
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
  async function answer(
    intent: ApprovalAction,
    event?: MouseEvent<HTMLButtonElement>,
    selections?: FileSelections,
  ) {
    if (!id || busy || answering.current === id) return;
    if (canMinimize && (intent === 'close' || intent === 'dismiss')) {
      setCollapsed(id);
      return;
    }
    // Dismissing the save review goes back without submitting a grant.
    const action =
      request?.confirming && (intent === 'close' || intent === 'dismiss') ? 'back' : intent;
    const allowed = action === 'allow' || action === 'allow-turn' || action === 'always';
    const after = inline?.node.dataset.after;
    const epoch = inline?.node.dataset.epoch ?? '';
    answering.current = id;
    setBusy(true);
    const input = event
      ? event.detail > 0
        ? 'pointer'
        : 'keyboard-or-assistive'
      : 'dialog-dismiss';
    logApproval({ event: 'submitting', id, action, input, allowed });
    try {
      if (!app.api.answerToolApproval) {
        setError('unavailable');
        return;
      }
      const defer = request?.resumable && (action === 'dismiss' || action === 'close');
      const navigate = action === 'review-always' || action === 'back';
      const name = action === 'always' ? operationLabel.current?.value.trim() : undefined;
      const reply =
        navigate || action === 'allow-turn' || action === 'always'
          ? action
          : defer
            ? 'defer'
            : allowed;
      await app.api.answerToolApproval(id, selections ?? (name ? { always: name } : reply));
      if (navigate || selections?.choices.some((entry) => entry.choice === 'always')) return;
      if (inline && target && request && after) {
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
                <span>{request.command || request.message}</span>
                <small>{commonText('viewDetails')}</small>
              </summary>
              <pre className={styles.request}>{request.detail}</pre>
            </details>
          ),
        });
      }
      logApproval({ event: 'answer-acknowledged', id });
      setRequest((current) => (current?.id === id ? null : current));
    } catch {
      logApproval({ event: 'answer-failed', id });
      if (requestId.current === id) setError('failed');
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
  const renderHeader = (title: string, showContext = true) => (
    <header className={styles.header}>
      <span className={styles.headerIcon}>
        <PermissionIcon />
      </span>
      <div>
        <h2 id="tool-approval-title">{title}</h2>
        {showContext && (
          <p>
            {request?.title}
            {scope !== 'operation' &&
              scope !== 'website' &&
              scope !== 'resource' &&
              !request?.workGrant &&
              !request?.remember &&
              !request?.items &&
              !request?.native?.grants && (
                <>
                  {' '}
                  ·{' '}
                  {request?.scope === 'task'
                    ? t('taskReadScope')
                    : request?.scope === 'turn'
                      ? t('permissionLastsForThisTurn')
                      : t('onlyAppliesToThisCall')}
                </>
              )}
          </p>
        )}
      </div>
      <button
        type="button"
        aria-label={canMinimize ? t('approvalLater') : commonText('close')}
        aria-disabled={busy}
        data-approval-action="close"
        onClick={(event) => void answer('close', event)}
      >
        ×
      </button>
    </header>
  );
  if (minimized)
    return (
      <button type="button" className={styles.resume} onClick={() => setCollapsed(undefined)}>
        <PermissionIcon />
        {t('approvalWaiting')}
      </button>
    );
  // Native buttons activate on Space keyup. A new request needs fresh button press state.
  const card = (
    <>
      {request?.scopeChanged && <p role="alert">{commonText('approvalChanged')}</p>}
      {(request?.taskId || request?.sceneId) && (
        <p className={styles.note}>
          {t('approvalTask')} · {request.taskTitle || request.taskId || request.sceneId}
        </p>
      )}
      {!request?.media &&
        renderHeader(
          confirming
            ? t('confirmSavedAccess')
            : sending
              ? t('reviewSend')
              : replacement
                ? commonText('reviewReplace')
                : t('thisActionNeedsYourPermission'),
        )}
      {request?.native ? (
        <NativeCard
          key={request.id}
          api={app.api}
          request={request}
          native={request.native}
          deny={() => void answer('deny')}
        />
      ) : request?.media ? (
        <RecordingCard
          key={request.id}
          api={app.api}
          request={request}
          media={request.media}
          renderHeader={renderHeader}
          deny={() => void answer('deny')}
        />
      ) : request?.items ? (
        <BatchReview
          key={request.id}
          request={request}
          items={request.items}
          busy={busy}
          error={error}
          answer={answer}
        />
      ) : (
        <>
          <div className={styles.body}>
            {!inline && <strong className={styles.action}>{request?.message}</strong>}
            {request?.confirming && request.remember && (
              <div className={styles.blockReason}>
                <strong>{operationTitle(request.remember.operation)}</strong>
                <p>
                  <bdi>{displayLocalPath(request.remember.path)}</bdi>
                </p>
                <p>{t('confirmScope')}</p>
              </div>
            )}
            {request?.localTool && <p>{t('localToolImpact')}</p>}
            {inline && request?.command ? (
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
            ) : request?.resumable || request?.localTool ? (
              <details open={request.localTool || !request.confirming}>
                <summary>{t('requestDetails')}</summary>
                <pre className={styles.request}>{request.detail}</pre>
              </details>
            ) : (
              <pre className={styles.request}>
                {request?.scope === 'resource' ? displayLocalPath(request.detail) : request?.detail}
              </pre>
            )}
            {confirming && scope === 'operation' && request?.operationLabel && (
              <label className={styles.operationLabel}>
                {t('operationLabel')}
                <input
                  key={id}
                  ref={operationLabel}
                  type="text"
                  maxLength={OPERATION_LABEL_LIMIT}
                  autoComplete="off"
                  placeholder={request.operationLabel}
                  disabled={busy}
                />
              </label>
            )}
            <p className={styles.note}>
              {scope === 'website' ? (
                <>
                  {t(confirming ? 'siteSavedScope' : 'siteTaskScope')} {t('siteCloudLimit')}
                </>
              ) : scope === 'operation' ? (
                t(
                  !confirming
                    ? 'operationTaskScope'
                    : request?.localTool
                      ? 'operationSavedScope'
                      : 'readSavedScope',
                )
              ) : scope === 'resource' ? (
                t(confirming ? 'fileSavedScope' : 'fileTaskScope')
              ) : request?.workGrant === 'directory' ? (
                t(request.confirming ? 'confirmProjectGrant' : 'projectGrantScope')
              ) : request?.workGrant ? (
                request.confirming ||
                request.workGrant === 'organize' ||
                request.workGrant === 'dispatch' ? (
                  <>
                    <strong>
                      {
                        {
                          read: t('workReadScope'),
                          organize: t('organizeScope'),
                          dispatch: t('dispatchScope'),
                          sandbox: t('sandboxScope'),
                          exact: t('exactScope'),
                        }[request.workGrant]
                      }
                    </strong>{' '}
                    {t(request.confirming ? 'workGrantManage' : 'workGrantIntro')}
                  </>
                ) : (
                  t('workGrantIntro')
                )
              ) : request?.scope === 'task' ? (
                t('taskReadImpact')
              ) : sending ? (
                t('sendImpact')
              ) : request?.resumable ? (
                t('approvalResumable')
              ) : request?.expiresAt ? (
                t('approvalExpiry')
              ) : (
                t('approvalWaitForever')
              )}
            </p>
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
          </div>
          {request && <ApprovalFooter request={request} answer={answer} busy={busy} />}
        </>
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
      onClose={() => void answer('dismiss')}
      onKeyDownCapture={guardActivation}
      className={styles.dialog}
      aria-labelledby="tool-approval-title"
    >
      {card}
    </Dialog>
  );
}
