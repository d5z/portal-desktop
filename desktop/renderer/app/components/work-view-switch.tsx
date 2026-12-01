import * as RadioGroup from '@radix-ui/react-radio-group';
import { Icon } from '../../shared/icons/icon';
import styles from './work.module.scss';

export function WorkViewSwitch({ topology, onChange }: { topology: boolean; onChange: (topology: boolean) => void }) {
  return <RadioGroup.Root className={styles.viewSwitch} aria-label="任务展示方式" orientation="horizontal"
    data-topology={topology} value={topology ? 'graph' : 'list'} onValueChange={value => onChange(value === 'graph')}>
    <RadioGroup.Item type="button" value="list"><Icon name="lucide-list" width="13" height="13" />列表</RadioGroup.Item>
    <RadioGroup.Item type="button" value="graph"><Icon name="composer-subagent" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" />拓扑</RadioGroup.Item>
  </RadioGroup.Root>;
}
