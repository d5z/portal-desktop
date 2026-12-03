import { useState } from 'react';
import { workPriorities, workStages } from '../../../shared/work';
import { Dialog } from '../../shared/components/dialog';
import type { WorkModel, WorkSavedView } from '../models/work';
import styles from './work.module.scss';

export function WorkTaskFilters({ work }: { work: WorkModel }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const count = Number(!!work.taskStage) + Number(!!work.taskPriority);
  const close = () => { setOpen(false); setName(''); };
  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>筛选{count ? ' · ' + count : ''}</button>
    <Dialog open={open} onClose={close} aria-label="任务筛选" className={styles.filterDialog}>
      <header className="dialog-heading"><h2>任务筛选</h2></header>
      <div className={`dialog-body ${styles.filterBody}`}>
        <div className={styles.filterFields}><label><span>状态</span><select aria-label="状态" value={work.taskStage} onChange={e => { work.taskStage = e.target.value as WorkSavedView['stage']; work.changed(); }}>
          <option value="">全部状态</option>{Object.entries(workStages).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label><span>优先级</span><select aria-label="优先级" value={work.taskPriority} onChange={e => { work.taskPriority = e.target.value as WorkSavedView['priority']; work.changed(); }}>
          <option value="">全部优先级</option>{Object.entries(workPriorities).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label></div>
        <form onSubmit={event => {
          event.preventDefault();
          const title = name.trim();
          if (!title || work.savedViews.some(view => view.name === title)) return;
          work.saveViews([...work.savedViews, { name: title, query: work.query, stage: work.taskStage, priority: work.taskPriority, projectId: work.projectId, layout: work.taskLayout }]);
          setName('');
        }}>
          <label><span>保存当前视图</span><input maxLength={60} placeholder="视图名称" value={name} onChange={e => setName(e.target.value)} /></label>
          <button disabled={!name.trim() || work.savedViews.some(view => view.name === name.trim())}>保存视图</button>
        </form>
        {!!work.savedViews.length && <ul aria-label="已保存的视图">{work.savedViews.map(view => <li key={view.name}>
          <button type="button" onClick={() => {
            work.selectProject(view.projectId); work.query = view.query; work.taskStage = view.stage; work.taskPriority = view.priority; work.setTaskLayout(view.layout); close();
          }}>{view.name}</button>
          <button type="button" aria-label={'删除视图「' + view.name + '」'} onClick={() => work.saveViews(work.savedViews.filter(row => row.name !== view.name))}>删除</button>
        </li>)}</ul>}
      </div>
      <footer className="dialog-footer"><button type="button" onClick={() => { work.query = ''; work.taskStage = ''; work.taskPriority = ''; work.changed(); }}>清除筛选</button>
        <button type="button" className="primary" onClick={close}>查看任务</button></footer>
    </Dialog>
  </>;
}
