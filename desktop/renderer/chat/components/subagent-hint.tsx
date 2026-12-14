import { t } from '../../locales/chat';
export type SubagentHintMode = 'configure' | 'enable';

export function SubagentSetupHint({
  mode,
  enabling = false,
  enableFailed = false,
  onConfigure,
  onEnable,
  onClose,
}: {
  mode: SubagentHintMode | null;
  enabling?: boolean;
  enableFailed?: boolean;
  onConfigure(): void;
  onEnable(): void;
  onClose(): void;
}) {
  if (!mode) return null;
  return (
    <aside id="subagent-setup-hint" aria-label={t('subagentTip')}>
      <span className="subagent-hint-text">
        {enableFailed
          ? t('unableToEnableTryAgain')
          : mode === 'enable'
            ? t('subagentConfiguredButDisabled')
            : t('runTasksInParallelWithSubagents')}
      </span>
      <button
        className="subagent-hint-action"
        type="button"
        disabled={enabling}
        onClick={mode === 'enable' ? onEnable : onConfigure}
      >
        {mode === 'enable' ? (enabling ? t('enabling') : t('enableNow')) : t('configure')}
      </button>
      <button
        className="subagent-hint-close"
        type="button"
        aria-label={t('dismissSubagentTip')}
        onClick={onClose}
      >
        ×
      </button>
    </aside>
  );
}
