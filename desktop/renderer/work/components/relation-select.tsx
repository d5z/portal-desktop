import { useState } from 'react';
import type { WorkItem } from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { WorkSearchField } from './search-field';
import styles from '../projects/overview.module.scss';

export type WorkRelationCandidate = { id: string; title: string; context?: string; disabled?: boolean };

export function workRelationTaskOptions(work: WorkModel, tasks: WorkItem[]): WorkRelationCandidate[] {
  const projects = new Map(work.projects.map(project => [project.id, project.name]));
  const parents = new Map(work.snapshot?.items?.map(task => [task.id, task.title]));
  return tasks.map(task => ({ id: task.id, title: task.title,
    context: ['任务', projects.get(task.projectId) || '未分配项目', parents.get(task.parentId)].filter(Boolean).join(' · ') }));
}

export function WorkRelationSelect({ candidates, kind, value, change, disabled }: {
  candidates: WorkRelationCandidate[];
  kind: string;
  value: string;
  change: (value: string) => void;
  disabled?: boolean;
}) {
  const [search, setSearch] = useState('');
  const needle = search.trim().toLocaleLowerCase();
  const shown = candidates.filter(option => option.id === value ||
    [option.title, option.context, option.id].some(text => text?.toLocaleLowerCase().includes(needle)));
  return <div className={styles.relationChoice}>
    <WorkSearchField clear={search && !disabled ? () => setSearch('') : undefined} clearLabel={'清除' + kind + '搜索'}>
      <input type="search" aria-label={'搜索' + kind} placeholder={'搜索' + kind} value={search}
        disabled={disabled} onChange={event => setSearch(event.target.value)} />
    </WorkSearchField>
    <select aria-label={kind.startsWith('已有') ? kind : '选择' + kind} value={value} disabled={disabled} onChange={event => change(event.target.value)}>
      <option value="">{shown.length ? '选择' + kind : '无匹配' + kind}</option>
      {shown.map(option => {
        const duplicate = candidates.some(row => row.id !== option.id && row.title === option.title);
        return <option key={option.id} value={option.id} disabled={option.disabled}>
          {option.title}{option.context && ' · ' + option.context}{duplicate && ' · ' + option.id.slice(-6)}
        </option>;
      })}
    </select>
  </div>;
}
