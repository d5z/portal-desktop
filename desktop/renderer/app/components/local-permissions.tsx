import { displayLocalPath } from '../../../shared/files/local';
import { useEffect, useId, useRef, useState } from 'react';
import { localeTag } from '../../../shared/i18n';
import type {
  StopReport,
  WorkspaceAccess,
  WorkspacePermission,
  WorkspaceCopyResult,
  FileResource,
  LocalFilePermissions,
  ResourceRule,
  SavedOperation,
} from '../../../shared/security';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import menuStyles from '../../shared/components/permissions.module.scss';
import { SettingsItem } from '../../shared/components/settings-surface';
import type { AppModel } from '../models/app';
import { AccessSettings, stopFeedback } from './access-mode';
import { DeviceSettings } from './device-permissions';
import { operationTitle } from './permissions';
import styles from './local-permissions.module.scss';

function LocationMenu({ onPick }: { onPick: (kind: 'file' | 'folder') => void }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.addLocation}
        aria-haspopup="menu"
        popoverTarget={id}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      >
        <Icon name="chat-plus" width="15" height="15" />
        {t('addLocation')}
        <Icon name="chat-chevron-down" width="14" height="14" />
      </button>
      <div
        id={id}
        popover="auto"
        {...dropdownMenuPopover}
        role="menu"
        aria-label={t('addLocation')}
        className={[menuStyles.menu, styles.locationMenu].join(' ')}
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') {
              event.stopPropagation();
              event.preventDefault();
            }
            event.currentTarget.hidePopover();
            trigger.current?.focus();
            return;
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const [first, last] = event.currentTarget.querySelectorAll('button');
          const start =
            event.key === 'Home' || (event.key !== 'End' && document.activeElement === last);
          (start ? first : last).focus();
        }}
      >
        {(['file', 'folder'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            role="menuitem"
            ref={(button) => {
              if (button) button.autofocus = kind === 'file';
            }}
            onClick={(event) => {
              event.currentTarget.parentElement!.hidePopover();
              onPick(kind);
            }}
          >
            {kind === 'file' ? t('addFile') : t('addFolder')}
          </button>
        ))}
      </div>
    </>
  );
}

function resourceName(item: FileResource) {
  if (item.kind === 'workspace') return t('workingDirectory');
  return item.dedicated ? t('dedicatedWorkspace') : displayLocalPath(item.path);
}

function ruleName(rule: ResourceRule) {
  switch (rule) {
    case 'ask':
      return t('workspaceUnassigned');
    case 'read':
      return t('workspaceRead');
    case 'edit':
      return t('workspaceEdit');
    case 'deny':
      return t('workspaceDenied');
    case 'deny_edit':
      return t('workspaceEditDenied');
  }
}
function DedicatedImport({
  id,
  revision,
  subscribe,
}: {
  id: string;
  revision: number;
  subscribe: NonNullable<AppModel['api']['onWorkspaceFiles']>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState('');
  type Issue = { name: string; status: Exclude<WorkspaceCopyResult, 'copied'> };
  const [result, setResult] = useState<{
    copied: number;
    total: number;
    issues: Map<string, Issue>;
  }>();
  useEffect(() => {
    let active = true;
    let copying = false;
    const stop = subscribe(id, revision, async (files) => {
      if (!active || copying || !files.length) return;
      copying = true;
      setResult(undefined);
      let copied = 0;
      const issues = new Map<string, Issue>();
      for (const file of files) {
        setProgress(file.name);
        const status: WorkspaceCopyResult = await file.copy().catch(() => 'unknown' as const);
        if (!active) return;
        if (status === 'copied') copied++;
        else issues.set(status + ':' + file.name, { status, name: file.name });
      }
      copying = false;
      setProgress('');
      setResult({ copied, total: files.length, issues });
    });
    return () => {
      active = false;
      stop();
    };
  }, [id, revision, subscribe]);
  return (
    <div className={styles.importArea}>
      <button
        type="button"
        disabled={!!progress}
        data-workspace-import={id}
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(event) => event.preventDefault()}
        onClick={() => picker.current?.click()}
      >
        {t('copyToDedicated')}
      </button>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        disabled={!!progress}
        data-workspace-import={id}
      />
      <small>{t('copyToDedicatedHint')}</small>
      <div role="status">
        {progress && t('importingCopy', { name: progress })}
        {result && (
          <>
            <p>{t('copiedToDedicated', { copied: result.copied, total: result.total })}</p>
            {Array.from(result.issues, ([key, { name, status }]) => {
              const reason = {
                conflict: t('copyConflict'),
                restricted: t('copyRestricted'),
                tooLarge: t('copyTooLarge'),
                failed: t('copyFailed'),
                unknown: t('copyUnconfirmed'),
              }[status];
              return (
                <p key={key}>
                  {name} · {reason}
                </p>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

type FileChoice = WorkspaceAccess | 'deny';

function ResourceRow({
  discard,
  item,
  save,
  revision,
  subscribe,
}: {
  item: FileResource;
  discard: () => void;
  save: (choice: FileChoice | 'ask' | null) => void;
  revision: number;
  subscribe?: AppModel['api']['onWorkspaceFiles'];
}) {
  const directory = item.kind === 'directory';
  const [draft, setDraft] = useState<FileChoice>();
  const inherited = item.parent;
  const restricted = inherited === 'deny' || inherited === 'deny_edit';
  const blocked =
    (!directory && item.rule === 'deny') || item.rule === 'deny_edit' ? item.rule : null;
  const adding = directory && (!item.rule || item.rule === 'ask');
  const rule = item.rule ?? inherited;
  const current =
    directory && rule === 'deny'
      ? 'deny'
      : rule === 'read' || (rule === 'edit' && !restricted)
        ? rule
        : 'ask';
  const choice = draft ?? (adding && inherited !== 'deny' ? 'read' : current);
  const changed = choice !== 'ask' && (adding || choice !== current) && inherited !== 'deny';
  const deleteHint =
    inherited && inherited !== 'ask'
      ? t('folderRuleInheritance', { rule: ruleName(inherited) })
      : t('folderRuleDeleteHint');
  return (
    <div className={styles.row}>
      <div className={styles.copy}>
        <strong>
          <bdi>{resourceName(item)}</bdi>
        </strong>
        {(item.kind === 'workspace' || item.dedicated) && (
          <small>
            {item.kind === 'workspace' && item.dedicated && t('dedicatedWorkspace')}{' '}
            <bdi>{displayLocalPath(item.path)}</bdi>
          </small>
        )}
        {!item.available ? (
          <small>{t('resourceUnavailable')}</small>
        ) : (
          inherited &&
          (restricted || !item.rule) && (
            <small>{t('parentRule', { rule: ruleName(inherited) })}</small>
          )
        )}
        {blocked && <small>{ruleName(blocked)}</small>}
        {directory && item.available && !adding && !changed && <small>{deleteHint}</small>}
        {changed && (
          <small>
            {choice === 'deny'
              ? t('denyFolderScope')
              : choice === 'edit'
                ? t(directory ? 'editFolderScope' : 'editScope')
                : t('readScope')}{' '}
            {t('ruleScopeChange')}
          </small>
        )}
      </div>
      {!item.available && item.kind !== 'workspace' && item.rule && (
        <button type="button" onClick={() => save(null)}>
          {t('deleteFolderRule')}
        </button>
      )}
      {item.available && (
        <div className={styles.fileActions}>
          {blocked ? (
            <button type="button" onClick={() => save('ask')}>
              {t('removeBlock')}
            </button>
          ) : (
            inherited !== 'deny' && (
              <select
                aria-label={resourceName(item)}
                value={choice}
                onChange={(event) => setDraft(event.target.value as FileChoice)}
              >
                {choice === 'ask' && (
                  <option value="ask" hidden disabled>
                    {t('workspaceUnassigned')}
                  </option>
                )}
                {directory && <option value="deny">{t('workspaceDenied')}</option>}
                <option value="read">{t('workspaceRead')}</option>
                <option value="edit" disabled={restricted}>
                  {t('workspaceEdit')}
                </option>
              </select>
            )
          )}
          {changed ? (
            <div className={styles.actions}>
              <button type="button" onClick={() => (adding ? discard() : setDraft(undefined))}>
                {directory ? t('discardChanges') : commonText('cancel')}
              </button>
              <button type="button" className="primary" onClick={() => save(choice)}>
                {commonText('save')}
              </button>
            </div>
          ) : directory && !adding ? (
            <button type="button" title={deleteHint} onClick={() => save(null)}>
              {t('deleteFolderRule')}
            </button>
          ) : (
            item.kind !== 'workspace' &&
            inherited !== 'deny' &&
            current !== 'ask' && (
              <button type="button" onClick={() => save('ask')}>
                {t('revokeGrant')}
              </button>
            )
          )}
        </div>
      )}
      {item.available &&
        item.dedicated &&
        item.rule === 'edit' &&
        !restricted &&
        !changed &&
        subscribe && (
          <DedicatedImport key={revision} id={item.id} revision={revision} subscribe={subscribe} />
        )}
    </div>
  );
}
type GrantChoice = 'ask' | 'always' | 'deny';
function OperationRow({
  grant,
  openTask,
  save,
}: {
  grant: SavedOperation;
  openTask?: () => void;
  save: (choice: GrantChoice) => void;
}) {
  const current = grant.blocked ? 'deny' : 'always';
  const [draft, setDraft] = useState<GrantChoice>(current);
  const title = operationTitle(grant.operation);
  return (
    <div className={styles.operation}>
      <div className={styles.row}>
        <div className={styles.copy}>
          <strong>{title}</strong>
          <small>
            <bdi>{displayLocalPath(grant.path)}</bdi>
          </small>
          {!grant.available && <small>{t('resourceUnavailable')}</small>}
          {grant.fallback === 'allow' && <small>{t('willInheritAccess')}</small>}
          {grant.fallback === 'deny' && <small>{t('remainsBlocked')}</small>}
        </div>
        <button type="button" onClick={() => save('ask')}>
          {grant.blocked ? t('removeBlock') : t('revokeGrant')}
        </button>
      </div>
      <details
        onToggle={(event) => {
          if (!event.currentTarget.open) setDraft(current);
        }}
      >
        <summary>{t('operationSettings')}</summary>
        <p>{t('savedOperationScope')}</p>
        {grant.operation === 'create' && <p>{t('createScope')}</p>}
        {grant.lastUsed != null && grant.lastTask && (
          <p>
            {t('operationLastUsed', {
              time: new Date(grant.lastUsed).toLocaleString(localeTag),
              task: grant.lastTask,
            })}{' '}
            {openTask && (
              <button type="button" onClick={openTask}>
                {t('viewOriginalTask')}
              </button>
            )}
          </p>
        )}
        <div className={styles.actions}>
          <label>
            {t('myChoice')}{' '}
            <select
              aria-label={title}
              value={draft}
              onChange={(event) => setDraft(event.target.value as GrantChoice)}
            >
              <option value="ask">{commonText('askEveryTime')}</option>
              <option value="always" disabled={!grant.available || grant.fallback === 'deny'}>
                {commonText('alwaysAllowOperation')}
              </option>
              <option value="deny">{t('declineTask')}</option>
            </select>
          </label>
          {draft !== current && (
            <>
              <button type="button" onClick={() => setDraft(current)}>
                {commonText('cancel')}
              </button>
              <button type="button" className="primary" onClick={() => save(draft)}>
                {commonText('save')}
              </button>
            </>
          )}
        </div>
      </details>
    </div>
  );
}

export function FirstAccess({ app }: { app: AppModel }) {
  const settings = app.snapshot?.settings;
  const [verified, setVerified] = useState<WorkspacePermission>();
  useEffect(() => {
    if (!app.showFirstAccess || !settings?.hasToken || app.snapshot?.portal.phase === 'starting')
      return;
    let active = true;
    app.api.workspacePermission?.().then(
      (value) => {
        if (active) setVerified(value);
      },
      () => {
        if (active) setVerified(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [
    app,
    app.showFirstAccess,
    app.snapshot?.portal.phase,
    settings?.hasToken,
    settings?.endpoint,
    settings?.workspace,
  ]);
  if (!app.showFirstAccess || !settings?.hasToken || !settings.being) return null;
  return (
    <aside className={styles.intro} aria-label={t('localPermissions')}>
      <div className={styles.context}>
        <strong>
          {settings.portalName} · {settings.being}
        </strong>
        <small>
          {verified?.dedicated && verified.rule === 'edit'
            ? t('dedicatedFirstAccess')
            : t('firstAccess')}
        </small>
      </div>
      <div className={styles.actions}>
        <button type="button" onClick={app.dismissFirstAccess}>
          {t('skipAccess')}
        </button>
      </div>
    </aside>
  );
}

export function LocalPermissions({ app }: { app: AppModel }) {
  const settings = app.snapshot?.settings;
  const api = app.api;
  const [data, setData] = useState<LocalFilePermissions>();
  const [pending, setPending] = useState(false);
  const [errorKey, setError] = useState<'load' | 'save'>();
  const error = errorKey
    ? t(errorKey === 'load' ? 'grantLoadFailed' : 'permissionChangeFailed')
    : '';
  const [notice, setNotice] = useState<{
    revoke: boolean | 'deleted';
    report: StopReport | void;
  }>();
  // The restarted engine publishes its PID before its permission endpoint is ready.
  const restarting = app.saving || app.snapshot?.portal.phase === 'starting';
  const connected = !!settings?.hasToken && !restarting && !!api.localFilePermissions;
  const [visibleTasks, setVisibleTasks] = useState<string[]>([]);
  const endpoint = settings?.endpoint;
  const inChat = app.view === 'chat';
  useEffect(() => {
    if (!connected || !inChat || !data?.grants.some((grant) => grant.lastTask)) return;
    let active = true;
    api.sceneTasks?.().then(
      (snapshot) => {
        if (active && endpoint === snapshot.endpoint)
          setVisibleTasks(snapshot.tasks.map((task) => task.id));
      },
      () => {
        if (active) setVisibleTasks([]);
      },
    );
    return () => {
      active = false;
    };
  }, [api, endpoint, connected, inChat, data]);
  const loadId = useRef(0);
  const subject = app.snapshot?.deliveryScope;
  useEffect(() => {
    const invalidate = () => ++loadId.current;
    const load = () => {
      const id = invalidate();
      setData(undefined);
      setError(undefined);
      setNotice(undefined);
      setPending(false);
      if (!connected) return;
      api.localFilePermissions!().then(
        (result) => {
          if (id === loadId.current && result) setData(result);
        },
        () => {
          if (id === loadId.current) setError('load');
        },
      );
    };
    const off = api.onAccessModeChanged?.(load);
    load();
    return () => {
      invalidate();
      off?.();
    };
  }, [api, connected, subject, endpoint]);
  async function refresh(pick?: 'file' | 'folder') {
    const id = ++loadId.current;
    setError(undefined);
    setNotice(undefined);
    setPending(true);
    try {
      const next = await api.localFilePermissions!(pick);
      if (id === loadId.current && next) setData(next);
    } catch {
      if (id === loadId.current) setError('load');
    } finally {
      if (id === loadId.current) setPending(false);
    }
  }
  async function save(action: () => Promise<void | StopReport>, revoke: boolean | 'deleted') {
    if (!data || pending) return;
    const id = ++loadId.current;
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const report = await action();
      if (id !== loadId.current) return;
      setNotice({ revoke, report });
      setData(undefined);
      const next = await api.localFilePermissions!().catch(() => null);
      if (id !== loadId.current) return;
      if (next) setData(next);
      else setError('load');
    } catch {
      if (id === loadId.current) setError('save');
    } finally {
      if (id === loadId.current) setPending(false);
    }
  }
  async function command(enabled: boolean) {
    if (!settings || app.saving || app.hasConnectionDraft) return;
    app.saving = true;
    app.changed();
    try {
      const next = await api.save({ ...settings, allowExec: enabled });
      if (
        app.snapshot?.settings.endpoint === settings.endpoint &&
        app.snapshot.settings.being === settings.being
      )
        app.applySnapshot(next);
    } catch (error) {
      console.error('[permissions] command setting failed', error);
      app.toastError(t('permissionChangeFailed'));
    } finally {
      app.saving = false;
      app.changed();
    }
  }
  const grants = data?.grants.filter((item) => !item.blocked) ?? [];
  const blocks = data?.grants.filter((item) => item.blocked) ?? [];
  const renderGrant = (grant: SavedOperation) => (
    <OperationRow
      key={grant.id}
      grant={grant}
      openTask={
        grant.lastTask && inChat && !app.hasConnectionDraft && visibleTasks.includes(grant.lastTask)
          ? () => {
              app.closeClientSettings();
              app.openSubagentTasks([grant.lastTask!], grant.lastTask!);
            }
          : undefined
      }
      save={(choice) =>
        void save(
          () =>
            choice === 'ask'
              ? api.revokeFileGrant!(grant.id, data!.revision)
              : api.setGrantBlocked!(grant.id, data!.revision, choice === 'deny'),
          choice === 'ask' && grant.fallback !== 'allow' && grant.fallback !== 'deny',
        )
      }
    />
  );
  return (
    <div className={styles.page}>
      <div className={styles.context}>
        <strong>{[settings?.portalName, settings?.being].filter(Boolean).join(' · ')}</strong>
        {!settings?.hasToken && <p>{t('signInAndConnectYourBeing')}</p>}
      </div>
      {connected && <AccessSettings />}
      {settings?.hasToken && restarting && <p role="status">{commonText('loading')}</p>}
      {connected && (
        <fieldset disabled={pending} className={styles.resources}>
          <div className={styles.heading}>
            <h3>{t('filesAndFolders')}</h3>
            {data && <LocationMenu onPick={refresh} />}
            <button type="button" disabled={!data && !error} onClick={() => void refresh()}>
              {t('reloadAccess')}
            </button>
          </div>
          {!data && !error && <p role="status">{commonText('loading')}</p>}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className={styles.notice}>
              {stopFeedback(
                t(
                  notice.revoke === 'deleted'
                    ? 'folderRuleDeleted'
                    : notice.revoke
                      ? 'grantRevoked'
                      : 'permissionSaved',
                ),
                notice.report,
              )}
            </p>
          )}
          {data && (
            <>
              {Object.entries({
                dedicated: data.resources.filter((item) => item.dedicated),
                folders: data.resources.filter((item) => !item.dedicated),
              }).map(
                ([group, resources]) =>
                  resources.length > 0 && (
                    <section className={styles.list} key={group}>
                      {resources.map((item) => (
                        <ResourceRow
                          key={JSON.stringify([item.id, data.revision])}
                          item={item}
                          revision={data.revision}
                          subscribe={api.onWorkspaceFiles}
                          discard={() =>
                            setData({
                              ...data,
                              resources: data.resources.filter((row) => row.id !== item.id),
                            })
                          }
                          save={(choice) =>
                            void save(
                              () => api.saveFileRule!(item.id, data.revision, choice),
                              choice === null
                                ? item.available
                                  ? 'deleted'
                                  : true
                                : choice === 'ask' &&
                                    item.rule !== 'deny' &&
                                    item.rule !== 'deny_edit' &&
                                    item.parent !== 'deny' &&
                                    item.parent !== 'deny_edit',
                            )
                          }
                        />
                      ))}
                    </section>
                  ),
              )}
              {(!!grants.length ||
                !!data.operations?.length ||
                !!data.workGrants?.length ||
                !!data.projectGrants?.length) && (
                <section>
                  <h3>{t('savedFileGrants')}</h3>
                  <div className={styles.list}>
                    {grants.map(renderGrant)}
                    {data.operations?.map((grant, index) => (
                      <div key={grant.id} className={styles.row}>
                        <div className={styles.copy}>
                          <strong>
                            <bdi>
                              {grant.origin ||
                                grant.tool ||
                                t('legacyOperation', { number: index + 1 })}
                            </bdi>
                          </strong>
                          {grant.label && <bdi>{grant.label}</bdi>}
                          <small>
                            {grant.origin
                              ? t('savedWebRead', { limit: grant.limit })
                              : t('savedExactOperation')}
                          </small>
                          {grant.saved != null && (
                            <small>
                              {t('operationSavedAt', {
                                time: new Date(grant.saved).toLocaleString(localeTag),
                              })}
                            </small>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={
                            grant.label
                              ? t('revokeNamedOperation', { name: grant.label })
                              : undefined
                          }
                          onClick={() =>
                            void save(() => api.revokeFileGrant!(grant.id, data.revision), true)
                          }
                        >
                          {t('revokeGrant')}
                        </button>
                      </div>
                    ))}
                    {data.workGrants?.map((grant) => (
                      <div key={grant.id} className={styles.row}>
                        <div className={styles.copy}>
                          <strong>
                            {
                              {
                                read: t('readPermission'),
                                organize: t('organizePermission'),
                                dispatch: t('dispatchPermission'),
                                sandbox: t('sandboxPermission'),
                                exact: t('exactPermission'),
                              }[grant.operation]
                            }
                          </strong>
                          <small>
                            <bdi>{grant.scene}</bdi>
                          </small>
                          {grant.target && (
                            <small>
                              <bdi>{grant.target}</bdi>
                            </small>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void save(() => api.revokeWorkGrant!(grant.id), true)}
                        >
                          {t('revokeGrant')}
                        </button>
                      </div>
                    ))}
                    {data.projectGrants?.map((grant) => (
                      <div key={grant.id} className={styles.row}>
                        <div className={styles.copy}>
                          <strong>
                            {t(grant.attach ? 'projectAttachment' : 'projectRegistration')} ·{' '}
                            <bdi>{grant.name}</bdi>
                          </strong>
                          <small>
                            <bdi>{displayLocalPath(grant.directory)}</bdi>
                          </small>
                          {grant.goalId && (
                            <small>
                              <bdi>{grant.goalId}</bdi>
                            </small>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void save(() => api.revokeProjectGrant!(grant.id), true)}
                        >
                          {t('revokeGrant')}
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {!!blocks.length && (
                <section>
                  <h3>{t('blockedActions')}</h3>
                  <div className={styles.list}>{blocks.map(renderGrant)}</div>
                </section>
              )}
            </>
          )}
        </fieldset>
      )}
      {settings?.hasToken && <p>{t('capabilityScope')}</p>}
      <section>
        <h3>{t('commandsAndTools')}</h3>
        <SettingsItem
          label={t('allowCommandExecution')}
          description={app.hasConnectionDraft ? t('pendingSettings') : t('commandScope')}
          htmlFor="exec-input"
        >
          <input
            id="exec-input"
            type="checkbox"
            role="switch"
            disabled={app.saving || pending || !settings?.hasToken || app.hasConnectionDraft}
            checked={!!settings?.allowExec}
            onChange={(event) => void command(event.currentTarget.checked)}
          />
        </SettingsItem>
        {app.snapshot?.commandSavePending && (
          <div role="alert" className={styles.row}>
            <span>{t('commandStopPending')}</span>
            <button
              type="button"
              disabled={app.saving || pending || app.hasConnectionDraft}
              onClick={() => void command(false)}
            >
              {t('retryCommandSave')}
            </button>
          </div>
        )}
        <SettingsItem label={t('localTools')}>
          <button
            type="button"
            disabled={pending}
            onClick={() => app.openPermissionApps('local-apps')}
          >
            {t('localApps')}
          </button>
        </SettingsItem>
        {api.home?.connectors && (
          <SettingsItem label={t('cloudApplications')}>
            <button
              type="button"
              disabled={pending}
              onClick={() => app.openPermissionApps('cloud-apps')}
            >
              {t('cloudApps')}
            </button>
          </SettingsItem>
        )}
      </section>
      {settings?.hasToken && !restarting && api.devicePermissions && api.changeDevicePermission && (
        <DeviceSettings api={api} />
      )}
      {settings?.hasToken && <p>{t('dataScope')}</p>}
    </div>
  );
}
