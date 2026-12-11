import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkTaskLayout } from '../models/work';
import styles from './work.module.scss';

export function WorkViewSwitch({ value, onChange }: { value: WorkTaskLayout; onChange: (value: WorkTaskLayout) => void }) {
  return <SegmentedTabs choice className={styles.viewSwitch} label="任务展示方式"
    value={value} onChange={onChange}
    options={[
      { value: 'list', label: <><WorkIcon name="list" width="14" height="14" /><span>列表</span></> },
      { value: 'board', label: <><WorkIcon name="board" width="14" height="14" /><span>看板</span></> },
    ]} />;
}
