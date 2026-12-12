import * as Collapsible from '@radix-ui/react-collapsible';
import { useId, useRef, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import type { WorkGoal } from '../../../shared/work/domain';
import { EmptyResults } from '../../shared/components/empty-results';
import { WorkIconButton } from '../components/button';
import { WorkFieldPicker, WorkMenuSetting, WorkPopover } from '../components/picker';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import { goalStateLabel, goalWork } from '../models/goal-view';
import { WorkProgressRing } from '../components/progress';
import styles from '../work.module.scss';
import list from './goal-list.module.scss';
import toolbar from '../tasks/task-toolbar.module.scss';

const goalStatuses = ['active', 'done'] as const;
const goalStatusChoices = goalStatuses.map(value => ({ value, label: goalStateLabel[value] }));

export function WorkGoalList({ work, host, menu, planWithBeing, toastError }: {
  planWithBeing: () => void;
  work: WorkModel; host?: HTMLDivElement | null;
  menu: (goal: WorkGoal) => Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
  toastError: (error: unknown) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [displayOpen, setDisplayOpen] = useState(false);
  const displayId = useId();
  const [saving, setSaving] = useState(false);
  const { filter, sort, group } = work.goalList;
  const update = (fields: Partial<WorkModel['goalList']>) => {
    Object.assign(work.goalList, fields);
    work.changed();
  };
  const visible = work.goals.filter(goal => filter === 'all' || (goal.status === 'active') === (filter === 'active'))
    .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active')
      || (sort === 'name' ? a.title.localeCompare(b.title, 'zh-CN') : b.updatedAt - a.updatedAt));
  const groups = group ? goalStatuses.map(status => ({
    label: goalStateLabel[status], rows: visible.filter(goal => goal.status === status),
  })).filter(section => section.rows.length) : [{ label: '', rows: visible }];
  const changeStatus = async (goal: WorkGoal, status: WorkGoal['status']) => {
    setSaving(true);
    try { await work.saveGoal(goal.id, { status }, goal.version); }
    catch (error) { toastError(error); }
    finally { setSaving(false); }
  };

  const renderRows = (rows: WorkGoal[]) => <ul className={list.rows}>
    {rows.map(goal => {
      const { progress } = goalWork(goal.id, work.projects, work.snapshot?.items || []);
      const actions = menu(goal);
      return <li className={list.row} key={goal.id} data-work-goal={goal.id} data-described={!!goal.outcome || undefined}>
        <WorkFieldPicker iconOnly className={list.state} label={`修改「${goal.title}」状态`} value={goal.status}
          description={progress.label} options={goalStatusChoices} disabled={saving} width={152}
          onChange={status => changeStatus(goal, status)}>
          <WorkProgressRing size={20} fraction={progress.denominator ? progress.completed / progress.denominator : 0} checked={goal.status === 'done'} />
        </WorkFieldPicker>
        <button type="button" className={list.identity} aria-labelledby={goal.id + '-title'} {...actions} onClick={() => {
          const { scrollTop, scrollLeft } = panel.current!;
          work.viewScroll.set(work.viewKey + ':page', { top: scrollTop, left: scrollLeft });
          work.openGoals(goal.id);
        }}>
          <span className={list.name}>
            <strong id={goal.id + '-title'} title={goal.title}>{goal.title}</strong>
            {goal.outcome && <span className={list.description} title={goal.outcome}>{goal.outcome}</span>}
          </span>
        </button>
        <WorkIconButton className={list.more} icon="more" compact label={`「${goal.title}」的目标操作`}
          title="目标操作" {...actions} onClick={actions.onContextMenu} />
      </li>;
    })}
  </ul>;

  const tools = <div className={toolbar.bar} role="group" aria-label="目标视图工具栏">
    <WorkFieldPicker filterButton className={toolbar.control} label="筛选目标状态" value={filter} active={filter !== 'active'}
      onChange={value => update({ filter: value })}
      options={[{ value: 'active', label: '未完成' }, { value: 'closed', label: '已结束' }, { value: 'all', label: '全部状态' }]} />
    <WorkIconButton icon="display" compact className={toolbar.control} label="目标显示选项" aria-haspopup="dialog"
      aria-expanded={displayOpen} popoverTarget={displayId} />
    <WorkIconButton icon="add" compact label="新建目标" aria-haspopup="dialog" onClick={() => work.createGoal()} />
  </div>;

  return <section className={styles.itemsPanel} ref={panel} data-work-scroll="page" aria-label="事项目标">
    {host ? createPortal(tools, host) : tools}
    <WorkPopover label="目标显示选项" id={displayId} align="end" initialFocus="button:enabled"
      className={toolbar.displayMenu} onOpenChange={setDisplayOpen}>
      <div className={toolbar.displaySection}>
        <WorkMenuSetting label="分组依据" value={group ? 'state' : ''} onChange={value => update({ group: value === 'state' })}
          options={[{ value: '', label: '不分组' }, { value: 'state', label: '按状态' }]} />
        <WorkMenuSetting label="排序依据" value={sort} onChange={value => update({ sort: value })}
          options={[{ value: 'updated', label: '最近更新' }, { value: 'name', label: '名称' }]} />
      </div>
    </WorkPopover>
    {visible.length ? <section className={styles.taskGroups} aria-label="目标列表">
      {groups.map(({ label, rows }) => label ? <Collapsible.Root asChild key={label} {...work.collapsible('goal-group:' + label, true)}>
        <section aria-label={label} className={list.group}>
          <h2><Collapsible.Trigger type="button">
            <WorkIcon name="chevron-right" width="12" height="12" />{label}
          </Collapsible.Trigger></h2>
          <Collapsible.Content>{renderRows(rows)}</Collapsible.Content>
        </section>
      </Collapsible.Root> : renderRows(rows))}
    </section> : work.goals.length ? <EmptyResults quiet compact
      title={filter === 'active' ? '暂无未完成目标' : '暂无已结束目标'}
      action={{ label: '查看全部目标', onClick: () => update({ filter: 'all' }) }} />
      : work.snapshot && <EmptyResults icon={<WorkIcon name="goal" />} title="暂无目标"
        description="说说你想达成的结果，和 Being 一起拆分任务、选择执行器并确定验收标准。"
        action={{ label: '与 Being 规划目标', onClick: planWithBeing }} />}
  </section>;
}
