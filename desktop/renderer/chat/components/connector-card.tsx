import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { chatConnectorOperation, type ChatConnectorAction, type ChatConnectorCardState, type ChatConnectorOperation, type ChatConnectorRecord } from '../../../shared/chat-connectors';
import { ConnectorIcon } from '../../shared/components/connector-icon';
import { Icon } from '../../shared/icons/icon';
import type { ChatBridge } from '../services/bridge';

type CardKind = ChatConnectorRecord['kind'];
const cardLabels = { connect: '连接应用', enable: '开启应用权限', reauthorize: '重新授权' };
const cardDescriptions = {
  connect: '连接账号后，即可在对话中使用此应用。',
  enable: '开启后，Being 可以在对话中调用所选工具。',
  reauthorize: '为原账号补充授权，恢复相关工具的访问权限。',
};

function ConnectorRow({ kind, name, iconURL, meta, description, detail, status, ready, actions, children }: {
  kind: CardKind; name: string; iconURL?: string; meta?: string; description?: string; detail?: string; status?: string;
  ready?: boolean; actions?: ReactNode; children?: ReactNode;
}) {
  return <section className="chat-connector-card" aria-label={cardLabels[kind]}>
    <div className="chat-connector-main">
      <div className="chat-connector-identity">
        <ConnectorIcon name={name} iconURL={iconURL} />
        <div className="chat-connector-copy">
          <div className="chat-connector-heading"><strong>{name}</strong>{meta && <span>{meta}</span>}</div>
          <p className="chat-connector-description">{description?.trim() || cardDescriptions[kind]}</p>
          {detail && <p>{detail}</p>}
          {status && <p className="chat-connector-status" data-ready={ready || undefined} role="status">{status}</p>}
        </div>
      </div>
      {actions}
    </div>
    {children}
  </section>;
}

export function ConnectorRecord({ record, bridge }: { record: ChatConnectorRecord; bridge?: ChatBridge }) {
  const [catalog, setCatalog] = useState<{ iconURL?: string; description?: string }>();
  useEffect(() => {
    if ((record.iconURL && record.appDescription?.trim()) || !bridge) return;
    let active = true;
    void bridge.connectorIcons().then(icons => {
      if (!active) return;
      const releaseId = record.releaseId ?? (record.kind === 'connect' ? record.key.slice('connect:'.length) : undefined);
      if (releaseId) {
        setCatalog(icons.find(icon => icon.releaseId === releaseId));
      } else {
        const name = record.appName ?? record.name;
        const matches = icons.filter(icon => icon.name === name);
        const urls = new Set(matches.flatMap(icon => icon.iconURL ? [icon.iconURL] : []));
        setCatalog(matches.length === 1 ? matches[0] : { iconURL: urls.size === 1 ? [...urls][0] : undefined });
      }
    });
    return () => { active = false; };
  }, [bridge, record]);
  const { kind } = record;
  const expired = record.status === 'available' && !!record.expiresAt && Date.parse(record.expiresAt) <= Date.now();
  const reauthorize = kind === 'reauthorize';
  const expiryLabel = reauthorize ? '重新授权请求已过期' : '开启请求已过期';
  const status = expired ? expiryLabel : {
    available: kind === 'connect' ? '待连接' : reauthorize ? '待重新授权' : '待确认开启',
    connecting: reauthorize ? '已发起重新授权' : '已发起连接',
    ready: kind === 'connect' ? '已连接' : reauthorize ? '已重新授权' : '已开启',
    unavailable: '已开启，暂不可调用', cancelled: '已暂缓', expired: expiryLabel, changed: '工具配置已变化',
  }[record.status];
  return <ConnectorRow kind={kind} name={record.appName || record.name} iconURL={record.iconURL || catalog?.iconURL}
    meta={[record.appName && record.name !== record.appName ? record.name : undefined, record.accountName].filter(Boolean).join(' · ')}
    description={record.appDescription?.trim() || catalog?.description} status={status} ready={record.status === 'ready'} />;
}

export type CardEntry = { key: string; action: ChatConnectorAction; savedRecord?: ChatConnectorRecord } |
  { key: string; action?: undefined; savedRecord: ChatConnectorRecord };
type CardResult = { card?: ChatConnectorCardState; failed: boolean };
const toolIdentity = (binding: NonNullable<ChatConnectorCardState['toolBinding']>) =>
  JSON.stringify([binding.installation_id, binding.connection_id, binding.component_id, binding.export]);

export function ConnectorCard({ entries, bridge, cancelled, onCancel, onContinue, continueDisabled, historySeq, onRecord }: {
  entries: CardEntry[]; bridge: ChatBridge; cancelled: boolean;
  onCancel: () => void; onContinue?: () => void; continueDisabled: boolean;
  historySeq?: number; onRecord: (seq: number, record: ChatConnectorRecord) => void;
}) {
  const [results, setResults] = useState<Map<string, CardResult>>(new Map());
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const sequence = useRef(0);
  const toolBindings = useRef(new Map<string, NonNullable<ChatConnectorCardState['toolBinding']>>());
  const operation = entries[0].action ? chatConnectorOperation(entries[0].action) : entries[0].savedRecord.kind;
  const isConnection = operation === 'connect';
  const isReauthorization = operation === 'reauthorize';
  const loadedCards = entries.map(({ action, key, savedRecord }) => {
    const expiresAt = action && action.kind !== 'connect' ? action.expires_at : savedRecord?.expiresAt;
    const result = results.get(key);
    const stored = !action && savedRecord && savedRecord.status !== 'cancelled'
      ? { ...savedRecord, status: savedRecord.status, description: '' } : undefined;
    const current = result?.card ?? stored;
    const expired = expiresAt !== undefined && Date.parse(expiresAt) <= Date.now() &&
      (current?.status === 'available' || !isReauthorization && !current && savedRecord?.status !== 'cancelled');
    const fallback = savedRecord?.name ?? (action?.kind === 'connector_tool_enablement' ? action.export : isReauthorization ? '重新授权' : '工具权限');
    const card: ChatConnectorCardState | undefined = expired
      ? { ...(current || { name: fallback, description: '' }), status: 'expired' }
      : current;
    return { key, action, expiresAt, card, fallback, archivedCancelled: !action && savedRecord?.status === 'cancelled',
      failed: !expired && !!result?.failed };
  });
  const toolCards = new Map<string, typeof loadedCards[number]>();
  for (const item of loadedCards) {
    if (!item.card?.toolBinding) continue;
    const identity = toolIdentity(item.card.toolBinding);
    const previous = toolCards.get(identity);
    if (!previous || previous.action?.kind === 'connector_tool_enablement_lookup') toolCards.set(identity, item);
  }
  const cards = loadedCards.filter(item => {
    if (item.card?.toolBinding) return toolCards.get(toolIdentity(item.card.toolBinding)) === item;
    return item.action?.kind !== 'connector_tool_enablement_lookup' ||
      !results.has(item.key) || !!item.card || item.failed;
  });
  const grouped = cards.length > 1;
  const available = cards.filter(item => item.action && item.card?.status === 'available' && !item.failed);
  const allReady = cards.every(item => item.card?.status === 'ready' && !item.failed);
  const allExpired = cards.every(item => item.card?.status === 'expired');
  const allCancelled = cancelled || cards.every(item => item.archivedCancelled);
  const failed = cards.some(item => item.failed);
  const canConfirm = available.length > 0 &&
    cards.every(item => !item.failed && (item.action && item.card?.status === 'available' || item.card?.status === 'ready'));
  const enableGroups = new Map<string, typeof available>();
  if (canConfirm && operation === 'enable') {
    for (const item of available) {
      const binding = item.card?.toolBinding;
      if (!binding) continue;
      const scope = binding.installation_id + '/' + binding.connection_id;
      const group = enableGroups.get(scope) ?? [];
      group.push(item);
      enableGroups.set(scope, group);
    }
  }
  const update = async (requestedOperation: ChatConnectorOperation, selected = available) => {
    const read = requestedOperation === 'read';
    const targets = (read ? loadedCards : selected).flatMap(({ action, key }) => action ? [{ action, key }] : []);
    if (pending.current || !targets.length) return;
    const request = ++sequence.current;
    pending.current = true;
    setBusy(true);
    const resolved = new Map<string, ChatConnectorCardState | null | undefined>();
    let ready = selected.length === available.length;
    const apply = async ({ key, action }: typeof targets[number]) => {
      const binding = toolBindings.current.get(key);
      if (!read && action.kind === 'connector_tool_enablement_lookup' && !binding) return false;
      const result = await bridge.connectorCard(
        read || action.kind === 'connector_tool_enablement_lookup' ? binding ?? action : action,
        requestedOperation,
      );
      if (request !== sequence.current) return false;
      if (result?.toolBinding) toolBindings.current.set(key, result.toolBinding);
      resolved.set(key, result);
      return result?.status === 'ready';
    };
    try {
      if (read) await Promise.all(targets.map(apply));
      else if (requestedOperation === 'enable' && targets.length > 1) {
        const bindings = selected.flatMap(item => item.card?.toolBinding ? [item.card.toolBinding] : []);
        const batch = bindings.length === targets.length ? await bridge.enableConnectorCards(bindings) : undefined;
        for (const item of selected) {
          const binding = item.card?.toolBinding;
          const status = binding && batch?.[binding.request_id];
          resolved.set(item.key, item.card && status ? { ...item.card, status } : undefined);
          ready &&= status === 'ready';
        }
      } else {
        ready = await apply(targets[0]) && ready;
      }
    } finally {
      if (request === sequence.current) {
        setResults(previous => {
          const next = new Map(previous);
          for (const [key, result] of resolved) {
            const optionalLookup = targets.find(target => target.key === key)?.action.kind === 'connector_tool_enablement_lookup';
            const failed = result === undefined || (!isConnection && result === null && !optionalLookup);
            next.set(key, { card: result ?? (failed ? previous.get(key)?.card : undefined), failed });
          }
          return next;
        });
        pending.current = false;
        setBusy(false);
      }
    }
    if (!read && ready && request === sequence.current) onContinue?.();
  };
  const refresh = useEffectEvent(() => { void update('read'); });
  useEffect(() => {
    refresh();
    const stop = bridge.subscribeConnectorCards(() => refresh());
    return () => { sequence.current++; pending.current = false; stop(); };
  }, [bridge]);

  const nextExpiry = Math.min(Infinity, ...cards.flatMap(({ card, expiresAt }) =>
    card?.status === 'available' && expiresAt ? [Date.parse(expiresAt)] : []));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => setResults(previous => new Map(previous)), Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [nextExpiry]);

  const remember = useEffectEvent(() => {
    if (!historySeq) return;
    for (const { action, card, key, expiresAt } of cards) {
      if (!action || !card) continue;
      onRecord(historySeq, { key, kind: operation, name: card.name, appName: card.appName,
        releaseId: card.releaseId, accountName: card.accountName, appDescription: card.appDescription, iconURL: card.iconURL,
        status: cancelled && card.status === 'available' ? 'cancelled' : card.status, expiresAt });
    }
  });
  useEffect(() => { remember(); }, [results, cancelled, historySeq, nextExpiry]);

  if (!cards.length) return null;
  if (!grouped && !cards.some(item => item.card) && (isConnection || !failed)) {
    const savedRecord = entries[0].savedRecord;
    return savedRecord ? <ConnectorRecord record={savedRecord} bridge={bridge} /> : null;
  }
  const status = (item: typeof cards[number]) => {
    const { card } = item;
    if (item.archivedCancelled || cancelled && card?.status === 'available') return '已暂缓。';
    if (item.failed) return '暂时无法核验工具或账号状态。';
    if (!card) return '正在核验权限…';
    if (!item.action && card.status === 'available') return '待确认开启';
    return {
      available: isConnection ? '' : isReauthorization ? '需要补充用户授权' : card.writes ? '可修改第三方数据' : '只读权限',
      connecting: isReauthorization ? '请完成对原账号的重新授权。' : '请在应用设置中完成连接。',
      ready: isConnection ? '已连接。可在对话中说「继续」。' : isReauthorization ? '已重新授权。请核对原操作结果后再试。' : '工具已开启。',
      unavailable: '工具已开启，当前暂不可调用。',
      expired: isReauthorization ? '重新授权请求已过期，请在对话中重新发起。' : '开启请求已过期，请在对话中重新发起。',
      changed: '工具配置已变化。请在对话中重新发起请求。',
    }[card.status];
  };
  const meta = (card?: ChatConnectorCardState) => card && [card.appName, card.accountName].filter(Boolean).join(' · ') || undefined;
  const first = cards[0];
  const sharedApp = cards.every(item => item.card?.appName === first.card?.appName);
  const appName = sharedApp ? first.card?.appName : undefined;
  const groupStatus = allCancelled ? '已暂缓开启。'
    : allExpired ? '开启请求已过期，请在对话中重新发起。'
    : busy && !cards.some(item => item.card) ? '正在核验权限…'
    : failed ? '部分权限暂时无法核验。'
    : allReady ? '权限已全部开启。'
    : cards.some(item => ['expired', 'changed', 'unavailable'].includes(item.card?.status ?? ''))
      ? '部分权限暂不可用，请展开查看详情。'
      : available.some(item => item.card?.writes) ? '包含可修改第三方数据的权限' : undefined;
  const name = appName || (grouped ? '应用权限' : first.card?.name ?? first.fallback);
  const toolsPreview = cards.slice(0, 2).map(item => (item.card?.name ?? item.fallback).replace(/^.*\./, '')).join('、');
  const confirmGroups = operation === 'enable' ? [...enableGroups] : [['single', available] as const];
  const actions = !cancelled && (failed || canConfirm || allReady && onContinue) ? <div className="chat-connector-buttons">
    {failed ? <button type="button" disabled={busy} onClick={() => void update('read')}>刷新状态</button>
      : canConfirm ? <>
        <button type="button" disabled={busy} onClick={onCancel}>{isConnection || isReauthorization ? '以后再说' : '取消'}</button>
        {confirmGroups.map(([scope, group]) => <button key={scope} type="button" data-primary
          disabled={busy || !!onContinue && continueDisabled} onClick={() => void update(operation, group)}>
          {busy ? '正在处理…' : isConnection ? '连接' : isReauthorization ? '重新授权' : confirmGroups.length > 1
            ? '开启 ' + group.map(item => item.card?.name ?? item.fallback).join('、')
            : group.length > 1 ? onContinue ? '全部开启并继续' : '确认全部开启'
              : onContinue ? '确认开启并继续' : '确认开启'}
        </button>)}
      </> : <button type="button" data-primary disabled={busy || continueDisabled} onClick={onContinue}>继续任务</button>}
  </div> : undefined;
  return <ConnectorRow kind={operation} name={name} iconURL={sharedApp ? first.card?.iconURL : undefined}
    meta={grouped ? `${cards.length} 项权限` : [appName ? first.card?.name : undefined, first.card?.accountName].filter(Boolean).join(' · ')}
    description={sharedApp ? first.card?.appDescription || (!grouped ? first.card?.description : undefined) : undefined}
    detail={!grouped && operation === 'enable' && first.card?.appDescription ? first.card.description : undefined}
    status={grouped ? groupStatus : status(first) || undefined} ready={allReady} actions={actions}>
    {grouped && <details key={allExpired ? 'expired' : 'permissions'} className="chat-connector-details">
      <summary>
        <Icon name="chat-chevron-right" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true" />
        <span>查看全部 {cards.length} 项</span>
        <span className="chat-connector-preview">{toolsPreview}{cards.length > 2 ? '…' : ''}</span>
      </summary>
      <ul>
        {cards.map(item => <li key={item.key}>
          <div className="chat-connector-heading"><strong>{item.card?.name ?? item.fallback}</strong>{meta(item.card) && <span>{meta(item.card)}</span>}</div>
          {item.card?.description && <p>{item.card.description}</p>}
          <p>{status(item)}</p>
        </li>)}
      </ul>
    </details>}
  </ConnectorRow>;
}
