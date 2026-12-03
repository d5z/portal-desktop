import type { WorkStage } from '../../../shared/work';
import { Icon, type IconName } from '../../shared/icons/icon';
import styles from './work.module.scss';

export const stageIcons = {
  backlog: 'lucide-circle-dashed',
  todo: 'lucide-circle',
  in_progress: 'lucide-circle-dot',
  review: 'lucide-message-circle-question-mark',
  blocked: 'lucide-circle-alert',
  done: 'lucide-circle-check',
  cancelled: 'lucide-circle-minus',
} satisfies Record<WorkStage, IconName>;

export function workPhaseIcon(id?: string): IconName {
  return id ? stageIcons[id as WorkStage] ?? 'lucide-circle' : 'lucide-circle-dashed';
}

export function WorkStageMark({ stage }: { stage: WorkStage }) {
  return <Icon name={stageIcons[stage]} className={styles.itemStageMark} data-work-stage-mark={stage} strokeWidth="1.8" />;
}
