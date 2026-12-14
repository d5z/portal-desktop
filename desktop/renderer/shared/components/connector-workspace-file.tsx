import { useConfirmation } from './confirmation-dialog';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { formatBytes } from '../lib/format-bytes';
import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import { connectorContextChanged, type ConnectorContext, type ConnectorImport, type ConnectorImportReceipt, type ConnectorResources } from '../../../shared/connector-resources';
import { HomeFileAction } from './being-files';

export const ConnectorResourceAction = createContext<ConnectorResources | undefined>(undefined);
export const workspaceCopyDeletionPrompt = {
  title: '删除工作区副本',
  message: '仅删除此文件的工作区副本？原飞书文档不受影响。',
  buttons: ['取消', '删除副本'],
};
const labels: Record<ConnectorImport['state'], string> = {
  pending: '导出完成，等待保存', copying: '导出完成，正在保存到工作区…', write_unknown: '保存结果确认中…',
  ready: '文件已保存到工作区', failed: '工作区保存失败', deleting: '正在删除工作区副本…', delete_unknown: '删除结果确认中…', deleted: '工作区副本已删除',
};
export function ConnectorWorkspaceFile({ initial }: { initial: ConnectorImportReceipt }) {
  const resources = useContext(ConnectorResourceAction), open = useContext(HomeFileAction);
  const deletion = useConfirmation(workspaceCopyDeletionPrompt);
  const [confirmed, setConfirmed] = useState(false);
  const [canWrite, setCanWrite] = useState(false);
  const [value, setValue] = useState<ConnectorImport | undefined>(initial.state ? initial : undefined);
  const [error, setError] = useState(''), [connected, setConnected] = useState(false), [busy, setBusy] = useState(false);
  const context = useRef<ConnectorContext | undefined>(undefined);
  const owner = useRef({ endpoint: '', account: '' });
  const revision = useRef(0), mutating = useRef(false), disposed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const root = `/v1/me/connector-imports/${encodeURIComponent(initial.import_id)}`;
  const update = useMemoizedFn(async () => {
    if (!resources || disposed.current || mutating.current || document.hidden) return;
    const request = ++revision.current;
    clearTimeout(timer.current);
    try {
      const current = await resources.context();
      if (request !== revision.current) return;
      owner.current.endpoint ||= current.endpoint;
      const switched = (current.endpoint && current.endpoint !== owner.current.endpoint) ||
        (current.account && owner.current.account && current.account !== owner.current.account);
      if (switched || !current.account || !current.endpoint) {
        context.current = undefined;
        setConnected(false); setConfirmed(false); setValue(initial.state ? initial : undefined);
        setError(switched ? '连接已切换，请回到对应 Being 的工作区查看文件。' : '请连接当前 Being 的 Home 账号后查看保存状态。');
        return;
      }
      if (context.current?.session !== current.session) setConfirmed(false);
      context.current = current;
      setConnected(true); setCanWrite(current.canWriteFiles);
      const next = await resources.request<ConnectorImport>(current, root);
      if (request !== revision.current) return;
      owner.current.account ||= current.account;
      setValue(next); setConfirmed(true); setError('');
      if (['pending', 'copying', 'write_unknown', 'deleting', 'delete_unknown'].includes(next.state)) timer.current = setTimeout(() => void update(), 2500);
    } catch (e) {
      if (request !== revision.current) return;
      setConfirmed(false); setError(e instanceof Error ? e.message : '无法查询保存状态');
    }
  });
  const resetValue = useEffectEvent(() => setValue(initial.state ? initial : undefined));
  useEffect(() => {
    disposed.current = false;
    const refresh = () => { void update(); };
    const invalidate = () => {
      revision.current += 1;
      context.current = undefined;
      setConfirmed(false); setConnected(false); resetValue(); setError('');
      refresh();
    };
    refresh();
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', refresh);
    window.addEventListener(connectorContextChanged, invalidate);
    return () => {
      disposed.current = true; revision.current += 1; clearTimeout(timer.current);
      window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener(connectorContextChanged, invalidate);
    };
  }, [resources, initial.import_id, update]);
  const mutate = async (remove: boolean) => {
    const current = context.current;
    if (!resources || !current || mutating.current) return;
    const request = ++revision.current;
    mutating.current = true; setBusy(true); setError(''); clearTimeout(timer.current);
    try {
      if (remove && !(await (resources.confirmDelete?.() ?? deletion.confirm()))) return;
      if (request !== revision.current) return;
      await resources.request(current, root + (remove ? '' : '/retry'), remove ? 'DELETE' : 'POST');
      if (request === revision.current) setValue(current => current && { ...current, state: remove ? 'deleting' : 'pending', path: null });
    } catch (e) { if (request === revision.current) setError(e instanceof Error ? e.message : '操作未完成'); }
    finally { mutating.current = false; if (!disposed.current) { setBusy(false); void update(); } }
  };
  return <section className="run-artifacts" aria-label="Connector 工作区文件">
    {deletion.dialog}
    <div><strong>{value?.name || '飞书导出文件'}</strong><p role="status">{connected && !confirmed && !error ? '正在核对工作区保存状态…' : value ? labels[value.state] : '工作区保存状态待核对'}</p>
      {value?.size_bytes !== undefined && <small>{formatBytes(value.size_bytes)}</small>}
      {value?.sha256 && <details><summary>文件摘要</summary><code>{value.sha256}</code></details>}
      {value?.error_code && <p>{value.error_code}</p>}{error && <p role="alert">{error}</p>}
      {connected && confirmed && value?.state === 'ready' && value.path && <><button type="button" onClick={() => open?.(value.path!, 'preview')}>查看文件</button><button type="button" onClick={() => open?.(value.path!, 'download')}>下载文件</button><button type="button" disabled={busy || !canWrite} title={canWrite ? undefined : '需要 files:write 权限，请重新登录授权'} onClick={() => void mutate(true)}>删除工作区副本</button></>}
      {connected && confirmed && value?.state === 'failed' && <button type="button" disabled={busy || !canWrite} title={canWrite ? undefined : '需要 files:write 权限，请重新登录授权'} onClick={() => void mutate(false)}>重试保存</button>}
      {error && <button type="button" disabled={busy} onClick={() => void update()}>刷新保存状态</button>}
    </div>
  </section>;
}
