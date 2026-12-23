import { localized, listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import {
  createContext,
  type ComponentType,
  type ComponentProps,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  chatConnectorOperation,
  connectorToolIdentity,
  connectorToolScope,
  type ChatConnectorAction,
  type ChatConnectorCardState,
  type ChatConnectorOperation,
  type ChatConnectorRecord,
} from '../../../shared/chat/connectors';
import { ConnectorIcon } from '../../shared/components/connector-icon';
import { Icon } from '../../shared/icons/icon';
import type { connectorCards } from '../models/connector-cards';
import type { ChatBridge } from '../services/bridge';

type CardKind = ChatConnectorRecord['kind'];
const cardLabels = localized(() => ({
  connect: t('connectApp'),
  enable: t('enableAppPermissions'),
  reauthorize: t('reauthorize'),
}));
const cardDescriptions = localized(() => ({
  connect: t('connectAppAccount'),
  enable: t('beingCanUseTheSelectedTools'),
  reauthorize: t('restoreToolAuthorization'),
}));

function ConnectorRow({
  kind,
  name,
  iconURL,
  meta,
  description,
  detail,
  status,
  ready,
  actions,
  children,
}: {
  kind: CardKind;
  name: string;
  iconURL?: string;
  meta?: string;
  description?: string;
  detail?: string;
  status?: string;
  ready?: boolean;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="chat-connector-card" aria-label={cardLabels()[kind]}>
      <div className="chat-connector-main">
        <div className="chat-connector-identity">
          <ConnectorIcon name={name} iconURL={iconURL} />
          <div className="chat-connector-copy">
            <div className="chat-connector-heading">
              <strong>{name}</strong>
              {meta && <span>{meta}</span>}
            </div>
            <p className="chat-connector-description">
              {description?.trim() || cardDescriptions()[kind]}
            </p>
            {detail && <p>{detail}</p>}
            {status && (
              <p className="chat-connector-status" data-ready={ready || undefined} role="status">
                {status}
              </p>
            )}
          </div>
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function ConnectorRecord({
  record,
  bridge,
}: {
  record: ChatConnectorRecord;
  bridge?: Pick<ChatBridge, 'connectorIcons'>;
}) {
  const [catalog, setCatalog] = useState<{ iconURL?: string; description?: string }>();
  useEffect(() => {
    if ((record.iconURL && record.appDescription?.trim()) || !bridge) return;
    let active = true;
    void bridge.connectorIcons().then((icons) => {
      if (!active) return;
      const releaseId =
        record.releaseId ??
        (record.kind === 'connect' ? record.key.slice('connect:'.length) : undefined);
      if (releaseId) {
        setCatalog(icons.find((icon) => icon.releaseId === releaseId));
      } else {
        const name = record.appName ?? record.name;
        const matches = icons.filter((icon) => icon.name === name);
        const urls = new Set(matches.flatMap((icon) => (icon.iconURL ? [icon.iconURL] : [])));
        setCatalog(
          matches.length === 1
            ? matches[0]
            : { iconURL: urls.size === 1 ? [...urls][0] : undefined },
        );
      }
    });
    return () => {
      active = false;
    };
  }, [bridge, record]);
  const { kind } = record;
  const expired =
    record.status === 'available' &&
    !!record.expiresAt &&
    Date.parse(record.expiresAt) <= Date.now();
  const reauthorize = kind === 'reauthorize';
  const expiryLabel = reauthorize
    ? t('reauthorizationRequestExpired')
    : t('activationRequestExpired');
  const status = expired
    ? expiryLabel
    : {
        available:
          kind === 'connect'
            ? t('awaitingConnection')
            : reauthorize
              ? t('awaitingReauthorization')
              : t('awaitingApproval'),
        connecting: reauthorize ? t('reauthorizationStarted') : t('connectionStarted'),
        ready:
          kind === 'connect'
            ? commonText('connected')
            : reauthorize
              ? t('reauthorized')
              : t('enabled'),
        unavailable: t('enabledButUnavailable'),
        cancelled: commonText('deferred'),
        expired: expiryLabel,
        changed: t('toolSettingsChanged'),
      }[record.status];
  return (
    <ConnectorRow
      kind={kind}
      name={record.appName || record.name}
      iconURL={record.iconURL || catalog?.iconURL}
      meta={[
        record.appName && record.name !== record.appName ? record.name : undefined,
        record.accountName,
      ]
        .filter(Boolean)
        .join(' · ')}
      description={record.appDescription?.trim() || catalog?.description}
      status={status}
      ready={record.status === 'ready'}
    />
  );
}

export type CardEntry =
  | { key: string; action: ChatConnectorAction; savedRecord?: ChatConnectorRecord }
  | { key: string; action?: undefined; savedRecord: ChatConnectorRecord };
type CardResult = { card?: ChatConnectorCardState; failed: boolean };

export function ConnectorCard({
  entries,
  bridge,
  cancelled,
  onCancel,
  onContinue,
  continueDisabled,
  historySeq,
  onRecord,
}: {
  entries: CardEntry[];
  bridge: Pick<
    ChatBridge,
    'connectorCard' | 'enableConnectorBatch' | 'subscribeConnectorCards' | 'connectorIcons'
  >;
  cancelled: boolean;
  onCancel: () => void;
  onContinue?: () => void;
  continueDisabled: boolean;
  historySeq?: number;
  onRecord: (seq: number, record: ChatConnectorRecord) => void;
}) {
  const [results, setResults] = useState<Map<string, CardResult>>(new Map());
  const [busy, setBusy] = useState(false);
  const [batchError, setBatchError] = useState(false);
  const pending = useRef(false);
  const sequence = useRef(0);
  const toolBindings = useRef(
    new Map<string, NonNullable<ChatConnectorCardState['toolBinding']>>(),
  );
  const operation = entries[0].action
    ? chatConnectorOperation(entries[0].action)
    : entries[0].savedRecord.kind;
  const isConnection = operation === 'connect';
  const isReauthorization = operation === 'reauthorize';
  const candidates = entries.map(({ action, key, savedRecord }) => {
    const expiresAt =
      action && action.kind !== 'connect' ? action.expires_at : savedRecord?.expiresAt;
    const expiry = expiresAt === undefined ? undefined : Date.parse(expiresAt);
    const result = results.get(key);
    const stored =
      !action && savedRecord && savedRecord.status !== 'cancelled'
        ? { ...savedRecord, status: savedRecord.status, description: '' }
        : undefined;
    const current = result?.card ?? stored;
    const expired =
      expiry !== undefined &&
      expiry <= Date.now() &&
      (current?.status === 'available' ||
        (!isReauthorization &&
          action?.kind !== 'dev_feishu_tool_lookup' &&
          !current &&
          savedRecord?.status !== 'cancelled'));
    const fallback =
      savedRecord?.name ??
      (action?.kind === 'connector_tool_enablement' || action?.kind === 'dev_feishu_tool_lookup'
        ? action.export
        : isConnection
          ? t('connectApp')
          : isReauthorization
            ? t('reauthorize')
            : t('toolPermissions'));
    const card: ChatConnectorCardState | undefined = expired
      ? { ...(current || { name: fallback, description: '' }), status: 'expired' }
      : current;
    const binding =
      card?.toolBinding ??
      toolBindings.current.get(key) ??
      (action?.kind === 'connector_tool_enablement' ? action : undefined);
    const toolIdentity = binding ? connectorToolIdentity(binding) : savedRecord?.toolIdentity;
    return {
      key,
      action,
      savedRecord,
      expiresAt,
      expiry,
      card,
      fallback,
      toolIdentity,
      discarded:
        action?.kind === 'dev_feishu_tool_lookup' && result && !result.card && !result.failed,
      archivedCancelled: !action && savedRecord?.status === 'cancelled',
      failed: !expired && !!result?.failed,
    };
  });
  const receiptTools = new Set(
    candidates.flatMap((item) =>
      item.toolIdentity && item.action?.kind !== 'dev_feishu_tool_lookup'
        ? [item.toolIdentity]
        : [],
    ),
  );
  const visible = new Map<string, (typeof candidates)[number]>();
  const priority = (item: (typeof candidates)[number]) =>
    item.failed
      ? 0
      : item.card?.status === 'ready' || item.card?.status === 'unavailable'
        ? 3
        : item.card?.status === 'available' && item.action
          ? 2
          : 1;
  for (const item of candidates) {
    if (
      item.discarded ||
      (item.action?.kind === 'dev_feishu_tool_lookup' &&
        item.toolIdentity &&
        receiptTools.has(item.toolIdentity))
    )
      continue;
    const identity = item.toolIdentity ?? item.key;
    const previous = visible.get(identity);
    if (
      !previous ||
      priority(item) > priority(previous) ||
      (priority(item) === priority(previous) &&
        (item.expiry ?? -Infinity) > (previous.expiry ?? -Infinity))
    )
      visible.set(identity, item);
  }
  const cards = [...visible.values()];
  const grouped = cards.length > 1;
  const available = cards.filter(
    (item) => item.action && item.card?.status === 'available' && !item.failed,
  );
  const allReady = cards.every((item) => item.card?.status === 'ready' && !item.failed);
  const allExpired = cards.every((item) => item.card?.status === 'expired');
  const allCancelled = cancelled || cards.every((item) => item.archivedCancelled);
  const failed = cards.some((item) => item.failed);
  const mixedScopes =
    operation === 'enable' &&
    new Set(
      cards.flatMap((item) =>
        item.card?.toolBinding ? [connectorToolScope(item.card.toolBinding)] : [],
      ),
    ).size > 1;
  const canConfirm =
    available.length > 0 &&
    !mixedScopes &&
    (operation !== 'enable' ||
      available.every(({ card }) => card?.toolBinding && typeof card.writes === 'boolean')) &&
    cards.every(
      (item) =>
        !item.failed &&
        ((item.action && item.card?.status === 'available') || item.card?.status === 'ready'),
    );
  const update = async (requestedOperation: ChatConnectorOperation, resume = false) => {
    const read = requestedOperation === 'read';
    const targets = (read ? candidates : available).flatMap(({ action, key }) =>
      action ? [{ action, key }] : [],
    );
    if (pending.current || !targets.length) return;
    const request = ++sequence.current;
    pending.current = true;
    setBusy(true);
    if (!read) setBatchError(false);
    const resolved = new Map<
      string,
      { result: ChatConnectorCardState | null | undefined; lookup: boolean }
    >();
    let ready = true;
    const apply = async ({ key, action }: (typeof targets)[number]) => {
      const result = await bridge.connectorCard(
        toolBindings.current.get(key) ?? action,
        operation === 'enable' ? 'read' : requestedOperation,
      );
      if (request !== sequence.current) return false;
      if (action.kind === 'connector_tool_enablement_ref' && result?.toolBinding)
        toolBindings.current.set(key, result.toolBinding);
      const reviewed = cards.find((item) => item.key === key)?.card;
      resolved.set(key, { result, lookup: action.kind === 'dev_feishu_tool_lookup' });
      return (
        result?.status === 'ready' &&
        (read ||
          operation !== 'enable' ||
          (result.writes === reviewed?.writes &&
            result.toolBinding?.accessRevision === reviewed?.toolBinding?.accessRevision)) &&
        (operation !== 'enable' ||
          (action.kind !== 'connect' && Date.parse(action.expires_at) > Date.now()))
      );
    };
    try {
      if (read) {
        const states = await Promise.all(targets.map(apply));
        ready = states.every(Boolean);
        if (request === sequence.current && targets.every(({ key }) => resolved.get(key)?.result))
          setBatchError(false);
      } else if (operation === 'enable') {
        const selected = targets.flatMap(({ key, action }) => {
          const card = available.find((item) => item.key === key)?.card;
          return card?.toolBinding && typeof card.writes === 'boolean'
            ? [{ action, binding: card.toolBinding, writes: card.writes }]
            : [];
        });
        const batch =
          selected.length === targets.length
            ? await bridge.enableConnectorBatch(selected)
            : undefined;
        if (request !== sequence.current) return;
        // A receipt confirms this request. A fresh read confirms what can be used now.
        // A lost receipt never causes a second write or an automatic chat turn.
        const confirmed = batch && 'statuses' in batch && batch.statuses.length === selected.length;
        const states = await Promise.all(
          cards.map(({ key, action }) => (action ? apply({ key, action }) : false)),
        );
        if (request !== sequence.current) return;
        ready =
          !!confirmed &&
          batch.statuses.every((status) => status === 'ready') &&
          states.every(Boolean);
        setBatchError(!confirmed && !states.every(Boolean));
      } else {
        ready = await apply(targets[0]);
      }
    } finally {
      if (request === sequence.current) {
        setResults((previous) => {
          const next = new Map(previous);
          for (const [key, { result, lookup }] of resolved) {
            const prior = previous.get(key)?.card;
            const stale =
              result &&
              !result.toolBinding &&
              (result.status === 'changed' || result.status === 'expired');
            const lastKnown =
              prior ??
              (stale ? entries.find((entry) => entry.key === key)?.savedRecord : undefined);
            next.set(key, {
              card:
                stale && lastKnown
                  ? { description: '', ...lastKnown, status: result.status, toolBinding: undefined }
                  : (result ??
                    (result === undefined || (!isConnection && !lookup) ? prior : undefined)),
              failed: lookup
                ? result === undefined && !!prior
                : result === undefined || (!isConnection && result === null),
            });
          }
          return next;
        });
        pending.current = false;
        setBusy(false);
      }
    }
    if ((!read || resume) && ready && request === sequence.current) onContinue?.();
  };
  const refresh = useEffectEvent(() => {
    void update('read');
  });
  const actionKeys = JSON.stringify(entries.flatMap((entry) => (entry.action ? [entry.key] : [])));
  useEffect(() => {
    refresh();
    const stop = bridge.subscribeConnectorCards(() => refresh());
    return () => {
      sequence.current += 1;
      pending.current = false;
      stop();
    };
  }, [bridge, actionKeys]);

  const nextExpiry = Math.min(
    Infinity,
    ...cards.flatMap(({ card, expiry }) =>
      (card?.status === 'available' || (card?.status === 'ready' && onContinue)) &&
      expiry !== undefined &&
      expiry > Date.now()
        ? [expiry]
        : [],
    ),
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(
      () => setResults((previous) => new Map(previous)),
      Math.max(0, nextExpiry - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [nextExpiry]);

  const remember = useEffectEvent(() => {
    if (!historySeq) return;
    for (const { action, card, key, expiresAt, toolIdentity } of cards) {
      if (!action || !card) continue;
      onRecord(historySeq, {
        key,
        toolIdentity,
        kind: operation,
        name: card.name,
        appName: card.appName,
        releaseId: card.releaseId,
        accountName: card.accountName,
        appDescription: card.appDescription,
        iconURL: card.iconURL,
        status: cancelled && card.status === 'available' ? 'cancelled' : card.status,
        expiresAt,
      });
    }
  });
  useEffect(() => {
    remember();
  }, [results, cancelled, historySeq, nextExpiry]);

  if (cards.length === 0) return null;
  if (!grouped && !cards.some((item) => item.card) && !failed) {
    const savedRecord = cards[0].savedRecord;
    return savedRecord ? <ConnectorRecord record={savedRecord} bridge={bridge} /> : null;
  }
  const status = (item: (typeof cards)[number]) => {
    const { card } = item;
    if (item.archivedCancelled || (cancelled && card?.status === 'available'))
      return t('permissionDeferred');
    if (item.failed) return t('cannotVerifyToolOrAccountStatus');
    if (!card) return t('checkingPermissions');
    if (!item.action && card.status === 'available') return t('awaitingApproval');
    return {
      available: isConnection
        ? ''
        : isReauthorization
          ? t('additionalUserAuthorizationRequired')
          : card.writes
            ? t('canModifyThirdPartyData')
            : t('readOnlyAccess'),
      connecting: isReauthorization
        ? t('finishReauthorizingTheOriginalAccount')
        : t('completeTheConnectionInAppSettings'),
      ready: isConnection
        ? t('connectedSayContinueInChat')
        : isReauthorization
          ? t('reauthorizedHint')
          : t('toolsEnabled'),
      unavailable: t('toolsEnabledButCurrentlyUnavailable'),
      expired: isReauthorization ? t('reauthorizationExpired') : t('activationExpired'),
      changed: t('requestMismatch'),
    }[card.status];
  };
  const meta = (card?: ChatConnectorCardState) =>
    (card && [card.appName, card.accountName].filter(Boolean).join(' · ')) || undefined;
  const first = cards[0];
  const sharedApp = cards.every((item) => item.card?.appName === first.card?.appName);
  const appName = sharedApp ? first.card?.appName : undefined;
  const groupStatus = allCancelled
    ? t('activationDeferred')
    : allExpired
      ? t('activationExpired')
      : busy && !cards.some((item) => item.card)
        ? t('checkingPermissions')
        : batchError
          ? t('activationUnconfirmed')
          : mixedScopes
            ? t('mixedAccounts')
            : failed
              ? t('somePermissionsCannotBeVerified')
              : allReady
                ? t('allPermissionsEnabled')
                : cards.some((item) => item.card?.status === 'changed')
                  ? t('activationExpiredHint')
                  : cards.some((item) =>
                        ['expired', 'unavailable'].includes(item.card?.status ?? ''),
                      )
                    ? t('unavailablePermissions')
                    : available.some((item) => item.card?.writes)
                      ? t('includesPermissionToModifyThirdParty')
                      : undefined;
  const name = appName || (grouped ? t('appPermissions') : (first.card?.name ?? first.fallback));
  const toolsPreview = cards
    .slice(0, 2)
    .map((item) => (item.card?.name ?? item.fallback).replace(/^.*\./, ''))
    .join(listSeparator);
  const canResume =
    allReady &&
    onContinue &&
    !mixedScopes &&
    cards.every(({ action, expiry }) => action && expiry !== undefined && expiry > Date.now());
  const actions =
    !cancelled && (batchError || failed || canConfirm || canResume) ? (
      <div className="chat-connector-buttons">
        {batchError || failed ? (
          <button type="button" disabled={busy} onClick={() => void update('read')}>
            {t('refreshStatus')}
          </button>
        ) : canConfirm ? (
          <>
            <button type="button" disabled={busy} onClick={onCancel}>
              {isConnection || isReauthorization ? t('later') : commonText('cancel')}
            </button>
            <button
              type="button"
              data-primary
              disabled={busy || (!!onContinue && continueDisabled)}
              onClick={() => void update(operation)}
            >
              {busy
                ? t('processing')
                : isConnection
                  ? t('connect')
                  : isReauthorization
                    ? t('reauthorize')
                    : grouped
                      ? onContinue
                        ? t('enableAllAndContinue')
                        : t('enableAll')
                      : onContinue
                        ? t('enableAndContinue')
                        : t('enable')}
            </button>
          </>
        ) : (
          <button
            type="button"
            data-primary
            disabled={busy || continueDisabled}
            onClick={() => void update('read', true)}
          >
            {t('resumeTask')}
          </button>
        )}
      </div>
    ) : undefined;
  return (
    <ConnectorRow
      kind={operation}
      name={name}
      iconURL={sharedApp ? first.card?.iconURL : undefined}
      meta={
        grouped
          ? [
              t('permissionCount', { length: cards.length }),
              !mixedScopes && first.card?.accountName,
            ]
              .filter(Boolean)
              .join(' · ')
          : [appName ? first.card?.name : undefined, first.card?.accountName]
              .filter(Boolean)
              .join(' · ')
      }
      description={
        sharedApp
          ? first.card?.appDescription || (!grouped ? first.card?.description : undefined)
          : undefined
      }
      detail={
        !grouped && operation === 'enable' && first.card?.appDescription
          ? first.card.description
          : undefined
      }
      status={grouped || batchError ? groupStatus : status(first) || undefined}
      ready={allReady}
      actions={actions}
    >
      {operation === 'enable' && canConfirm && !batchError && <p>{t('cloudToolScope')}</p>}
      {grouped && (
        <details key={allExpired ? 'expired' : 'permissions'} className="chat-connector-details">
          <summary>
            <Icon
              name="chat-chevron-right"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            />
            <span>{t('viewAll', { count: cards.length })}</span>
            <span className="chat-connector-preview">
              {toolsPreview}
              {cards.length > 2 ? '…' : ''}
            </span>
          </summary>
          <ul>
            {cards.map((item) => (
              <li key={item.key}>
                <div className="chat-connector-heading">
                  <strong>{item.card?.name ?? item.fallback}</strong>
                  {meta(item.card) && <span>{meta(item.card)}</span>}
                </div>
                {item.card?.description && <p>{item.card.description}</p>}
                <p>{status(item)}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </ConnectorRow>
  );
}

export const ConnectorCardRenderer = createContext<{
  Card: ComponentType<ComponentProps<typeof ConnectorCard>>;
  prepare: (...args: Parameters<typeof connectorCards>) => {
    cards: ReturnType<typeof connectorCards>;
    bodies: Map<string, string>;
  };
} | null>(null);
