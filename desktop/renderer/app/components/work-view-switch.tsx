import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Icon } from '../../shared/icons/icon';
import type { WorkTaskLayout } from '../models/work';
import styles from './work.module.scss';

export function WorkViewSwitch({ value, onChange }: { value: WorkTaskLayout; onChange: (value: WorkTaskLayout) => void }) {
  return <SegmentedTabs choice className={styles.viewSwitch} label="任务展示方式"
    value={value} onChange={onChange}
    options={[
      { value: 'list', label: <><Icon name="lucide-list" width="13" height="13" />列表</> },
      { value: 'board', label: <><Icon name="lucide-kanban" width="14" height="14" />看板</> },
      { value: 'graph', label: <><Icon name="composer-subagent" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" />拓扑</> },
    ]} />;
}
