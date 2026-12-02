import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Icon } from '../../shared/icons/icon';
import styles from './work.module.scss';

export function WorkViewSwitch({ topology, onChange }: { topology: boolean; onChange: (topology: boolean) => void }) {
  return <SegmentedTabs choice className={styles.viewSwitch} label="任务展示方式"
    value={topology ? 'graph' : 'list'} onChange={value => onChange(value === 'graph')}
    options={[
      { value: 'list', label: <><Icon name="lucide-list" width="13" height="13" />列表</> },
      { value: 'graph', label: <><Icon name="composer-subagent" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" />拓扑</> },
    ]} />;
}
