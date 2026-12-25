import type { ReactNode } from 'react';
import { t } from '../../locales/work';
import { Icon } from '../../shared/icons/icon';
import { Asterisk, Orbit } from 'lucide-react';
import { agvExecutor, claudeExecutor, geminiExecutor } from '../../../shared/work/executor';
import deepseek from '../assets/executors/deepseek.svg';
import gemini from '../assets/executors/gemini.png';
import styles from '../work.module.scss';

// DeepSeek artwork is ICON.svg from DeepSeek's official brand assets.
// Gemini artwork is the sparkle icon from gemini.google.com.
const brands = new Map<string, { name: string; icon: ReactNode }>([
  ['codex', { name: 'Codex', icon: <Icon name="openai" width="16" height="16" /> }],
  ['deepseek', { name: 'DeepSeek', icon: <img src={deepseek} alt="" width="16" height="16" /> }],
  [agvExecutor.id, { name: agvExecutor.name, icon: <Orbit size={16} color="#5481dc" /> }],
  [
    geminiExecutor.id,
    { name: geminiExecutor.name, icon: <img src={gemini} alt="" width="16" height="16" /> },
  ],
  [
    claudeExecutor.id,
    { name: claudeExecutor.name, icon: <Asterisk size={16} color="#cf6747" strokeWidth={3} /> },
  ],
]);

export function WorkExecutorMark({
  executor,
  showName = false,
}: {
  executor: string;
  showName?: boolean;
}) {
  const brand = brands.get(executor);
  const name =
    brand?.name ||
    (executor === 'being'
      ? 'Being'
      : executor === 'internal'
        ? t('builtInSubagent')
        : executor || t('noExecutorAssigned'));
  return (
    <span
      className={styles.executorMark}
      data-executor={executor || undefined}
      translate="no"
      role={showName ? undefined : 'img'}
      aria-label={showName ? undefined : name}
      title={name}
    >
      {brand?.icon ?? (
        <Icon
          name={
            executor === 'internal' ? 'composer-subagent' : executor ? 'chat-agent' : 'rail-work'
          }
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {showName && name}
    </span>
  );
}
