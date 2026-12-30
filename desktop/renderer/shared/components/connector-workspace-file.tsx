import { localized } from '../../../shared/i18n';
import { t } from '../locales/common';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { formatBytes } from '../lib/format-bytes';
import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  connectorContextChanged,
  type ConnectorContext,
  type ConnectorImport,
  type ConnectorImportReceipt,
  type ConnectorResources,
} from '../../../shared/home/connectors';
import { useConfirmation } from './confirmation-dialog';
import { HomeFileAction } from './being-files';

export const ConnectorResourceAction = createContext<ConnectorResources | undefined>(undefined);
export const workspaceCopyDeletionPrompt = localized(() => ({
  title: t('deleteWorkspaceCopy'),
  message: t('deleteWorkspaceCopyConfirm'),
  buttons: [t('cancel'), t('deleteCopy')],
}));
const labels = localized((): Record<ConnectorImport['state'], string> => ({
  pending: t('exportedWaitingToSave'),
  copying: t('exportedSavingToWorkspace'),
  write_unknown: t('confirmingSave'),
  ready: t('fileSavedToWorkspace'),
  failed: t('couldNotSaveToWorkspace'),
  deleting: t('deletingWorkspaceCopy'),
  delete_unknown: t('confirmingDeletion'),
  deleted: t('workspaceCopyDeleted'),
}));
export function ConnectorWorkspaceFile({ initial }: { initial: ConnectorImportReceipt }) {
  const resources = useContext(ConnectorResourceAction),
    open = useContext(HomeFileAction);
  const { confirm, cancel, dialog } = useConfirmation();
  const [confirmed, setConfirmed] = useState(false);
  const [canWrite, setCanWrite] = useState(false);
  const [value, setValue] = useState<ConnectorImport | undefined>(
    initial.state ? initial : undefined,
  );
  const [error, setError] = useState(''),
    [connected, setConnected] = useState(false),
    [busy, setBusy] = useState(false);
  const context = useRef<ConnectorContext | undefined>(undefined);
  const owner = useRef({ endpoint: '', account: '' });
  const revision = useRef(0),
    mutating = useRef(false),
    disposed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const root = `/v1/me/connector-imports/${encodeURIComponent(initial.import_id)}`;
  const update = useMemoizedFn(async () => {
    if (!resources || disposed.current || mutating.current || document.hidden) return;
    if (!confirmed) setError('');
    const request = ++revision.current;
    clearTimeout(timer.current);
    try {
      const current = await resources.context();
      if (request !== revision.current) return;
      owner.current.endpoint ||= current.endpoint;
      const switched =
        (current.endpoint && current.endpoint !== owner.current.endpoint) ||
        (current.account && owner.current.account && current.account !== owner.current.account);
      if (switched || !current.account || !current.endpoint) {
        context.current = undefined;
        setConnected(false);
        setConfirmed(false);
        setValue(initial.state ? initial : undefined);
        setError(switched ? t('connectionChanged') : t('connectHome'));
        return;
      }
      if (context.current?.session !== current.session) setConfirmed(false);
      context.current = current;
      setConnected(true);
      setCanWrite(current.canWriteFiles);
      const next = await resources.request<ConnectorImport>(current, root);
      if (request !== revision.current) return;
      owner.current.account ||= current.account;
      setValue(next);
      setConfirmed(true);
      setError('');
      if (
        ['pending', 'copying', 'write_unknown', 'deleting', 'delete_unknown'].includes(next.state)
      )
        timer.current = setTimeout(() => void update(), 2500);
    } catch (e) {
      if (request !== revision.current) return;
      setConfirmed(false);
      setError(e instanceof Error && e.message ? e.message : t('unableToCheckSaveStatus'));
    }
  });
  const resetValue = useEffectEvent(() => setValue(initial.state ? initial : undefined));
  useEffect(() => {
    disposed.current = false;
    const refresh = () => {
      void update();
    };
    const invalidate = () => {
      cancel();
      revision.current += 1;
      context.current = undefined;
      setConfirmed(false);
      setConnected(false);
      resetValue();
      setError('');
      refresh();
    };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener(connectorContextChanged, invalidate);
    return () => {
      disposed.current = true;
      revision.current += 1;
      clearTimeout(timer.current);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener(connectorContextChanged, invalidate);
    };
  }, [resources, initial.import_id, update, cancel]);
  const mutate = async (remove: boolean) => {
    const current = context.current;
    if (!resources || !current || mutating.current) return;
    const request = ++revision.current;
    mutating.current = true;
    setBusy(true);
    setError('');
    clearTimeout(timer.current);
    try {
      if (
        remove &&
        !(await (resources.confirmDelete?.() ?? confirm(workspaceCopyDeletionPrompt())))
      )
        return;
      if (request !== revision.current) return;
      await resources.request(current, root + (remove ? '' : '/retry'), remove ? 'DELETE' : 'POST');
      if (request === revision.current)
        setValue(
          (current) =>
            current && { ...current, state: remove ? 'deleting' : 'pending', path: null },
        );
    } catch (e) {
      if (request === revision.current)
        setError(e instanceof Error ? e.message : t('actionIncomplete'));
    } finally {
      mutating.current = false;
      if (!disposed.current) {
        setBusy(false);
        void update();
      }
    }
  };
  const original = initial.state === 'ready' ? initial : undefined;
  const sha256 = value?.sha256 ?? (original?.path === value?.path ? original?.sha256 : undefined);
  let status = value ? labels()[value.state] : t('workspaceSaveUnconfirmed');
  if (!confirmed) {
    if (resources && !error) status = t('checkingWorkspaceSaveStatus');
    else if (value?.state === 'ready') status = t('previousWorkspaceSaveUnverified');
  }
  return (
    <section className="run-artifacts" aria-label={t('connectorWorkspaceFile')}>
      {dialog}
      <div>
        <strong>{value?.name || t('feishuExport')}</strong>
        <p role="status">{status}</p>
        {value?.size_bytes !== undefined && <small>{formatBytes(value.size_bytes)}</small>}
        {confirmed &&
          value?.state === 'ready' &&
          original?.sha256 &&
          value.sha256 &&
          original.sha256.toLowerCase() !== value.sha256.toLowerCase() && (
            <p role="status">{t('importVersionChanged')}</p>
          )}
        {sha256 && (
          <details>
            <summary>{t('fileSummary')}</summary>
            <code>{sha256}</code>
          </details>
        )}
        {value?.error_code && <p>{value.error_code}</p>}
        {error && <p role="alert">{error}</p>}
        {connected && confirmed && value?.state === 'ready' && value.path && (
          <>
            <button
              type="button"
              onClick={() => open?.(value.path!, 'preview', sha256 ? { sha256 } : undefined)}
            >
              {t('viewFile')}
            </button>
            <button
              type="button"
              onClick={() => open?.(value.path!, 'download', sha256 ? { sha256 } : undefined)}
            >
              {t('downloadFile')}
            </button>
            <button
              type="button"
              disabled={busy || !canWrite}
              title={canWrite ? undefined : t('signInAgainToGrantFiles')}
              onClick={() => void mutate(true)}
            >
              {t('deleteWorkspaceCopy')}
            </button>
          </>
        )}
        {connected && confirmed && value?.state === 'failed' && (
          <button
            type="button"
            disabled={busy || !canWrite}
            title={canWrite ? undefined : t('signInAgainToGrantFiles')}
            onClick={() => void mutate(false)}
          >
            {t('retrySaving')}
          </button>
        )}
        {(error || (connected && confirmed && value?.state === 'ready' && sha256)) && (
          <button type="button" disabled={busy} onClick={() => void update()}>
            {t('refreshSaveStatus')}
          </button>
        )}
      </div>
    </section>
  );
}
