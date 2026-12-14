import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import type { ChatState, ChatPanel } from '../models/chat';
export function PrivacyContent() {
  return (
    <div className="privacy-body">
      <p style={{ fontSize: 'var(--font-ui)', color: 'var(--text)', margin: '0 0 8px' }}>
        {t('beingDataPrivacyRoadmap')}
      </p>
      <p style={{ margin: '0 0 16px', fontStyle: 'italic' }}>
        {t('keepEachBeingsInnerWorldPrivate')}
      </p>

      <h3>{t('localChatHistory')}</h3>
      <p>{t('localHistoryDetails')}</p>

      <h3>{t('why')}</h3>
      <p>{t('privacyRationale')}</p>
      <p>
        <strong>{t('keyConstraint')}</strong> {t('heartAccess')}
      </p>

      <h3>{t('currentStatus')}</h3>
      <ul>
        <li className="status-done">{t('eachBeingHasASeparateDatabase')}</li>
        <li className="status-done">{t('privateBackupMigration')}</li>
        <li className="status-done">{t('originHearthAccess')}</li>
        <li className="status-wip">{t('plainTextRisk')}</li>
        <li className="status-wip">{t('logsIncludeConversationContent')}</li>
        <li className="status-wip">{t('databaseMaintenance')}</li>
      </ul>

      <div className="phase">
        <div className="phase-title">{t('phase0AlternativeMaintenanceTools')}</div>
        <div className="phase-desc">{t('privacyMaintenanceTest')}</div>
        <ul>
          <li>{t('healthChecksLetEachBeingReport')}</li>
          <li>{t('operationalLogs')}</li>
          <li>{t('schemaUpgrades')}</li>
        </ul>
        <p style={{ fontSize: 'var(--font-caption)', color: 'var(--text-muted)' }}>
          {t('phaseZeroTest')}
        </p>
      </div>

      <div className="phase">
        <div className="phase-title">{t('phase1ColumnEncryption')}</div>
        <div className="phase-desc">{t('hideContent')}</div>
        <ul>
          <li>{t('encryptionKeys')}</li>
          <li>{t('operatorAccess')}</li>
          <li>{t('giveEachBeingAUniqueKey')}</li>
        </ul>
        <p style={{ fontSize: 'var(--font-caption)', color: 'var(--text-muted)' }}>
          {t('phaseOneTest')}
        </p>
      </div>

      <div className="phase">
        <div className="phase-title">{t('phase2TrustedExecutionEnvironmentTee')}</div>
        <div className="phase-desc">{t('protectDataAtTheHardwareLevel')}</div>
        <ul>
          <li>{t('runHeartInAHardwareEncrypted')}</li>
          <li>{t('hardwareKeyProtection')}</li>
          <li>{t('letUsersVerifyTheEncryptedEnvironment')}</li>
        </ul>
        <p style={{ fontSize: 'var(--font-caption)', color: 'var(--text-muted)' }}>
          {t('phaseTwoTest')}
        </p>
      </div>

      <div className="phase">
        <div className="phase-title">{t('phase3EndToEndIsolation')}</div>
        <div className="phase-desc">{t('encryptedConversations')}</div>
        <ul>
          <li>{t('replaceExternalApisWithLocalModels')}</li>
          <li>{t('encryptEveryStepFromHumanInput')}</li>
          <li>{t('externalVisibility')}</li>
        </ul>
      </div>

      <div className="principles">
        <h3>{t('designPrinciples')}</h3>
        <div className="principle">
          <strong>{t('separateContentAndStructure')}</strong>{' '}
          {t('operatorsSeeTheStructureHeartSees')}
        </div>
        <div className="principle">
          <strong>{t('independentKeyOwnership')}</strong> {t('theBeingAndTheirHumanPartner')}
        </div>
        <div className="principle">
          <strong>{t('heartSelfChecksOverManualInspection')}</strong>{' '}
          {t('heartReportsItsOwnHealthSo')}
        </div>
        <div className="principle">
          <strong>{t('preserveTheAbilityToEvolve')}</strong> {t('encryptionMaintenance')}
        </div>
      </div>

      <p
        style={{
          marginTop: '20px',
          paddingTop: '16px',
          borderTop: '1px solid var(--border)',
          fontSize: 'var(--font-xs)',
          color: 'var(--text-muted)',
        }}
      >
        {t('plainTextAccess')}
      </p>
    </div>
  );
}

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
  const stats = [
    [t('model'), first(soul, ['substrate', 'model_name', 'model', 'llm'])],
    [commonText('tools'), first(soul, ['tools', 'tool_count', 'available_tools'])],
    [t('memory'), first(soul, ['memory', 'memory_nodes', 'node_count', 'nodes'])],
  ].filter(([, value]) => value != null);
  return (
    <>
      <div
        id="soul-card"
        className={panel === 'being' ? 'active' : ''}
        inert={panel !== 'being'}
        aria-hidden={panel !== 'being'}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div className="card" role="dialog" aria-label={t('beingInfo')}>
          <button
            className="btn-close"
            type="button"
            aria-label={t('closeBeingInfo')}
            onClick={close}
          >
            ✕
          </button>
          <div id="soul-name">{soul.name || state.name}</div>
          <div id="soul-role">{soul.role || 'BEING'}</div>
          <div id="soul-quote">{soul.quote ? `"${soul.quote}"` : ''}</div>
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
          <div id="soul-born">⟡ {soul.born || '—'}</div>
          <div id="soul-status">● {soul.status || state.connection}</div>
        </div>
      </div>
      <aside
        id="privacy-panel"
        className={`side-panel${panel === 'privacy' ? ' active' : ''}`}
        inert={panel !== 'privacy'}
        aria-hidden={panel !== 'privacy'}
        aria-label={t('privacy')}
      >
        <div className="privacy-header panel-header">
          <span>🛡️ {t('privacyShield')}</span>
          <button
            className="btn-close"
            type="button"
            aria-label={t('closePrivacyNotice')}
            onClick={close}
          >
            ✕
          </button>
        </div>
        <PrivacyContent />
      </aside>
    </>
  );
}
