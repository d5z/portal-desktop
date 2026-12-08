import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import type { ChatConnectorAction, ChatConnectorCardState, ChatConnectorOperation, ChatConnectorRecord } from '../../../shared/chat-connectors';
import { Icon } from '../../shared/icons/icon';
import { connectorCardKey } from '../models/connector-cards';
import type { ChatBridge } from '../services/bridge';

function ConnectorRow({ connection, name, meta, description, status, children }: {
  connection: boolean; name: string; meta?: string; description?: string; status?: string; children?: ReactNode;
}) {
  return <section className="chat-connector-card" aria-label={connection ? '连接应用' : '开启应用工具'}>
    <Icon className="chat-connector-icon" name={connection ? 'plugin' : 'permission-shield'} aria-hidden="true" width="16" height="16"
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    <div className="chat-connector-copy">
      <div className="chat-connector-heading"><strong>{name}</strong>{meta && <span>{meta}</span>}</div>
      {description && <p>{description}</p>}
      {status && <p role="status">{status}</p>}
    </div>
    {children}
  </section>;
}

export function ConnectorRecord({ record }: { record: ChatConnectorRecord }) {
  const connection = record.kind === 'connect';
  const expired = record.status === 'available' && !!record.expiresAt && Date.parse(record.expiresAt) <= Date.now();
  const status = expired ? '开启请求已过期' : {
    available: connection ? '待连接' : '待确认开启', connecting: '已发起连接', ready: connection ? '已连接' : '已开启',
    unavailable: '已开启，暂不可调用', cancelled: '已取消开启', expired: '开启请求已过期', changed: '工具配置已变化',
  }[record.status];
  return <ConnectorRow connection={connection} name={record.name} meta={record.appName} status={status} />;
}

export function ConnectorCard({ action, bridge, cancelled, onCancel, onContinue, continueDisabled, historySeq, onRecord }: {
  action: ChatConnectorAction; bridge: ChatBridge; cancelled: boolean; onCancel: () => void;
  onContinue?: () => void; continueDisabled: boolean;
  historySeq?: number; onRecord: (seq: number, record: ChatConnectorRecord) => void;
}) {
  const [card, setCard] = useState<ChatConnectorCardState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const sequence = useRef(0);
  const toolBinding = useRef<ChatConnectorCardState['toolBinding']>(undefined);
  const isConnection = action.kind === 'connect';
  const key = connectorCardKey(action);
  const expiresAt = action.kind === 'connect' ? undefined : action.expires_at;
  const update = async (operation: ChatConnectorOperation) => {
    if (pending.current) return;
    const request = ++sequence.current;
    pending.current = true;
    setBusy(true);
    const result = await bridge.connectorCard(operation === 'read' ? toolBinding.current ?? action : action, operation);
    if (request !== sequence.current) return;
    pending.current = false;
    setBusy(false);
    if (result === undefined || (!isConnection && result === null)) {
      setFailed(true);
      return;
    }
    setFailed(false);
    // A successful write advances Home's revision. Retain the verified binding for status reads.
    if (result?.toolBinding) toolBinding.current = result.toolBinding;
    setCard(result);
    return result;
  };
  const refresh = useEffectEvent(() => { void update('read'); });
  useEffect(() => {
    refresh();
    const stop = bridge.subscribeConnectorCards(() => refresh());
    return () => { sequence.current++; pending.current = false; stop(); };
  }, [bridge]);

  useEffect(() => {
    if (!expiresAt || card?.status !== 'available') return;
    const timer = setTimeout(() => setCard(previous => previous?.status === 'available' ? { ...previous, status: 'expired' } : previous),
      Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt, card?.status]);

  useEffect(() => {
    if (card && historySeq) onRecord(historySeq, {
      key, kind: isConnection ? 'connect' : 'enable', name: card.name, appName: card.appName,
      status: cancelled ? 'cancelled' : card.status, expiresAt,
    });
  }, [card, cancelled, expiresAt, historySeq, isConnection, key, onRecord]);

  if (!card && (isConnection || !failed)) return null;
  const status = cancelled ? '已取消开启。' : failed ? '暂时无法核验工具或账号状态。' : card && {
    available: isConnection ? '' : card.writes ? '该工具可修改第三方数据。' : '该工具为只读。',
    connecting: '请在应用设置中完成连接，再返回聊天。',
    ready: isConnection ? '应用已连接。可在对话中说「继续」。' : '工具已开启。',
    unavailable: '工具已开启，当前暂不可调用。',
    expired: '开启请求已过期。请在对话中重新发起请求。',
    changed: '工具配置已变化。请在对话中重新发起请求。',
  }[card.status];
  return <ConnectorRow connection={isConnection} name={card?.name ?? '开启工具'}
    meta={card && [card.appName, card.accountName].filter(Boolean).join(' · ') || undefined}
    description={!cancelled && !failed && card?.status === 'available' ? card.description : undefined} status={status || undefined}>
    {!cancelled && <div className="chat-connector-buttons">
      {failed ? <button type="button" disabled={busy} onClick={() => void update('read')}>刷新状态</button>
        : card?.status === 'available' ? <>
          {isConnection ? null : <button type="button" disabled={busy} onClick={onCancel}>取消</button>}
          <button type="button" data-primary disabled={busy || !!onContinue && continueDisabled} onClick={async () => {
            const result = await update(isConnection ? 'connect' : 'enable');
            if (result?.status === 'ready') onContinue?.();
          }}>
            {isConnection ? '连接' : onContinue ? '确认开启并继续' : '确认开启'}
          </button>
        </> : card?.status === 'ready' && onContinue && <button type="button" data-primary disabled={busy || continueDisabled} onClick={onContinue}>继续任务</button>}
    </div>}
  </ConnectorRow>;
}
