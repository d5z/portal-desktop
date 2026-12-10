import * as Collapsible from '@radix-ui/react-collapsible';
import { useRef, useState, type ComponentProps } from 'react';
import type { WorkGoal } from '../../../shared/work';
import { EmptyResults } from '../../shared/components/empty-results';
import { WorkButton, WorkIconButton } from './work-button';
import { WorkSearchField } from './work-search-field';
import { WorkPopover } from './work-picker';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import { goalStateLabel, goalWork } from '../models/work-goal-view';
import { WorkProgress } from './work-progress';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';
import list from './work-goal-list.module.scss';

const goalStatuses = ['active', 'done'] as const;

export function WorkGoalList({ work, menu, toastError }: {
  work: WorkModel;
  menu: (goal: WorkGoal) => Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
  toastError: (error: unknown) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [saving, setSaving] = useState(false);
  const { filter, query, sort, group } = work.goalList;
  const update = (fields: Partial<WorkModel['goalList']>) => {
    Object.assign(work.goalList, fields);
    work.changed();
  };
  const search = query.trim().toLocaleLowerCase();
  const visible = work.goals.filter(goal =>
    (filter === 'all' || (goal.status === 'active') === (filter === 'active')) &&
    (!search || goal.title.toLocaleLowerCase().includes(search) || goal.outcome.toLocaleLowerCase().includes(search)),
  ).sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active')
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
      const { projectCount, progress } = goalWork(goal.id, work.projects, work.snapshot?.items || []);
      const actions = menu(goal);
      const hasFacts = progress.total > 0 || projectCount > 0;
      return <li className={list.row} key={goal.id} data-work-goal={goal.id} data-described={!!(goal.outcome || hasFacts) || undefined}>
        <button type="button" className={list.identity} aria-labelledby={goal.id + '-title'} {...actions} onClick={() => {
          const { scrollTop, scrollLeft } = panel.current!;
          work.viewScroll.set(work.viewKey + ':page', { top: scrollTop, left: scrollLeft });
          work.openGoals(goal.id);
        }}>
          <WorkIcon name="goal" width="20" height="20" />
          <span className={list.name}>
            <strong id={goal.id + '-title'} title={goal.title}>{goal.title}</strong>
            {goal.outcome && <span className={list.description} title={goal.outcome}>{goal.outcome}</span>}
          </span>
        </button>
        {hasFacts && <div className={list.facts}>
          {progress.total > 0 && <WorkProgress completion={progress} scope="goal" />}
          {projectCount > 0 && <span>{projectCount} 个项目</span>}
        </div>}
        <label className={list.state}>
          <WorkStageMark stage={goal.status === 'done' ? 'done' : 'todo'} />
          <select aria-label={`修改「${goal.title}」状态`} value={goal.status} disabled={saving}
            onChange={event => void changeStatus(goal, event.target.value as WorkGoal['status'])}>
            {goalStatuses.map(status => <option key={status} value={status}>{goalStateLabel[status]}</option>)}
          </select>
        </label>
        <WorkIconButton className={list.more} icon="more" compact label={`「${goal.title}」的目标操作`}
          title="目标操作" {...actions} onClick={actions.onContextMenu} />
      </li>;
    })}
  </ul>;

  return <section className={styles.itemsPanel} ref={panel} data-work-scroll="page" aria-label="事项目标">
    <div className={styles.taskListHeader} role="group" aria-label="目标视图工具栏">
      <span className={styles.taskListCount}>{visible.length} 个目标</span>
      <div className={`${styles.taskListToolbar} ${list.toolbar}`}>
        <select aria-label="筛选目标状态" value={filter} onChange={event => update({ filter: event.target.value as typeof filter })}>
          <option value="active">未完成</option><option value="closed">已结束</option><option value="all">全部状态</option>
        </select>
        <WorkSearchField clear={query ? () => update({ query: '' }) : undefined} clearLabel="清除目标搜索">
          <input type="search" aria-label="搜索目标" placeholder="搜索目标" value={query} onChange={event => update({ query: event.target.value })} />
        </WorkSearchField>
        <WorkButton className={list.display} icon="settings" variant="secondary" aria-label="目标显示选项" aria-haspopup="dialog" popoverTarget="work-goal-display">
          <span>显示</span>
        </WorkButton>
        <WorkPopover label="目标显示选项" id="work-goal-display" align="end" className={list.displayMenu}
          initialFocus="select">
          <label>排序<select aria-label="目标排序" value={sort} onChange={event => update({ sort: event.target.value as typeof sort })}>
            <option value="updated">最近更新</option><option value="name">名称</option>
          </select></label>
          <label>分组<select aria-label="目标分组" value={group ? 'state' : ''} onChange={event => update({ group: event.target.value === 'state' })}>
            <option value="">不分组</option><option value="state">按状态</option>
          </select></label>
        </WorkPopover>
      </div>
    </div>
    {visible.length ? <section className={styles.taskGroups} aria-label="目标列表">
      {groups.map(({ label, rows }) => label ? <Collapsible.Root asChild key={label} {...work.collapsible('goal-group:' + label, true)}>
        <section aria-label={label} className={list.group}>
          <h2><Collapsible.Trigger type="button">
            <WorkIcon name="chevron-right" width="12" height="12" />{label}<small>{rows.length}</small>
          </Collapsible.Trigger></h2>
          <Collapsible.Content>{renderRows(rows)}</Collapsible.Content>
        </section>
      </Collapsible.Root> : renderRows(rows))}
    </section> : <EmptyResults quiet compact={!!work.goals.length || !!search}
      title={!work.goals.length ? '暂无目标' : search ? '没有匹配的目标' : filter === 'active' ? '暂无未完成目标' : '暂无已结束目标'}
      description={search ? '可以调整搜索词。' : work.goals.length ? '可以切换状态查看其他目标。' : '输入名称即可创建目标。'}
      action={search ? { label: '清除搜索', onClick: () => update({ query: '' }) }
        : work.goals.length > 0 && filter !== 'all' ? { label: '查看全部目标', onClick: () => update({ filter: 'all' }) } : undefined} />}
  </section>;
}
