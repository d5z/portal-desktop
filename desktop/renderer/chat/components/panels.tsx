import { t } from '../../locales/chat';
import { Icon } from '../../shared/icons/icon';
import styles from './about-being.module.scss';
import { LegalLinks } from '../../shared/components/legal-links';
import { Dialog } from '../../shared/components/dialog';
import { t as commonText } from '../../shared/locales/common';
import type { ChatState, ChatPanel } from '../models/chat';
function statValue(value: unknown): string {
  if (Array.isArray(value)) return String(value.length);
  if (value && typeof value === 'object') {
    const nested = first(value as Record<string, unknown>, [
      'node_count',
      'nodes',
      'count',
      'total',
    ]);
    return nested == null ? String(Object.keys(value).length) : statValue(nested);
  }
  return String(value);
}
function first(info: Record<string, unknown>, keys: string[]) {
  return keys
    .map((key) => info[key])
    .find((value) => value !== undefined && value !== null && value !== '');
}
export function ChatInfoPanels({
  state,
  panel,
  close,
}: {
  state: ChatState;
  panel: ChatPanel;
  close: () => void;
}) {
  const soul = state.soul;
  const web = !state.desktop;
  const connectionLabels: Record<string, string> = {
    online: t('aboutOnline'),
    offline: t('aboutOffline'),
    reconnecting: t('aboutReconnecting'),
    degraded: t('aboutUnstable'),
  };
  const stats = [
    [t('model'), first(soul, ['substrate', 'model_name', 'model', 'llm'])],
    [commonText('tools'), first(soul, ['tools', 'tool_count', 'available_tools'])],
    [t('memory'), first(soul, ['memory', 'memory_nodes', 'node_count', 'nodes'])],
  ].filter(([, value]) => value != null);
  return (
    <>
      <Dialog
        id="soul-card"
        className={web ? styles.card : undefined}
        open={panel === 'being'}
        onClose={close}
        aria-label={t(web ? 'aboutBeingWeb' : 'beingInfo')}
      >
        <button
          className="btn-close"
          type="button"
          aria-label={t('closeBeingInfo')}
          onClick={close}
        >
          ✕
        </button>
        {web && (
          <header className={styles.brand}>
            <span aria-hidden="true" />
            <h2>{t('aboutBeingWeb')}</h2>
          </header>
        )}
        <div id="soul-name">{state.displayName || soul.name || state.name}</div>
        {web && (
          <div className={styles.status} data-state={state.connection} role="status">
            {connectionLabels[state.connection] ?? commonText('connecting')}
          </div>
        )}
        {(!web || (soul.role && soul.role !== 'BEING')) && (
          <div id="soul-role">{soul.role || 'BEING'}</div>
        )}
        {(!web || soul.quote) && (
          <div id="soul-quote">{soul.quote ? `"${soul.quote}"` : ''}</div>
        )}
        <div id="soul-stats" hidden={!stats.length}>
          {stats.map(([label, value]) => (
            <div key={String(label)} className="soul-stat">
              <div className="value" title={statValue(value)}>
                {statValue(value)}
              </div>
              <div className="label">{String(label)}</div>
            </div>
          ))}
        </div>
        {(!web || (soul.born && soul.born !== '—')) && (
          <div id="soul-born">⟡ {soul.born || '—'}</div>
        )}
        {web ? (
          <a
            className={styles.download}
            href="https://www.meetbeing.cn/?view=download"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('aboutDownload')}
            <Icon name="arrow-up-right-16" />
          </a>
        ) : (
          <div id="soul-status">● {soul.status || state.connection}</div>
        )}
        <LegalLinks />
      </Dialog>
      <aside
        id="privacy-panel"
        className={`side-panel${panel === 'privacy' ? ' active' : ''}`}
        inert={panel !== 'privacy'}
        aria-hidden={panel !== 'privacy'}
        aria-label={commonText('privacyPolicy')}
      >
        <div className="privacy-header panel-header">
          <span>🛡️ {commonText('privacyPolicy')}</span>
          <button
            className="btn-close"
            type="button"
            aria-label={t('closePrivacyNotice')}
            onClick={close}
          >
            ✕
          </button>
        </div>
        <LegalLinks />
      </aside>
    </>
  );
}
