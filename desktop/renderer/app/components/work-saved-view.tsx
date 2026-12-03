import { useId, useState } from 'react';
import { Dialog } from '../../shared/components/dialog';
import type { WorkModel } from '../models/work';
import { defaultWorkTaskView } from '../models/work-task-view';
import styles from './work.module.scss';

export function WorkSavedViewControls({ work }: { work: WorkModel }) {
  const [mode, setMode] = useState<'create' | 'rename' | 'copy' | 'delete'>();
  const [name, setName] = useState('');
  const menu = useId();
  const view = work.savedView;
  const options = work.taskViewSettings;
  const defaults = defaultWorkTaskView(work.taskView);
  const configured = options.query.trim() || options.archive || options.layout === 'board' || options.topology ||
    options.group !== defaults.group || options.sort !== defaults.sort || options.manualOrder.length ||
    Object.values(options.filters).some(values => values?.length) || options.columns.join() !== defaults.columns.join();
  const label = mode === 'delete' ? '删除视图' : mode === 'rename' ? '重命名视图' : mode === 'copy' ? '复制视图' : 'Save as View';
  const open = (next: NonNullable<typeof mode>) => {
    setMode(next); setName(next === 'copy' ? view!.name + ' 副本' : next === 'rename' ? view!.name : '');
  };
  return <>
    {view ? <>
      {work.savedViewDirty && <span role="status" className={styles.hint}>未保存变更</span>}
      <button type="button" className={styles.secondaryButton} popoverTarget={menu}>视图操作</button>
      <div id={menu} popover="auto" role="dialog" aria-label="视图操作" className={styles.taskPropertyPopover}
        onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.hidePopover(); }}>
        {work.savedViewDirty && <>
          <button type="button" onClick={() => work.saveView()}>保存变更</button>
          <button type="button" onClick={() => work.restoreView()}>恢复已保存配置</button>
        </>}
        <button type="button" onClick={() => open('rename')}>重命名视图</button>
        <button type="button" onClick={() => open('copy')}>复制视图</button>
        <button type="button" onClick={() => open('delete')}>删除视图</button>
      </div>
    </> : configured ? <button type="button" className={styles.secondaryButton} onClick={() => open('create')}>Save as View</button> : null}
    {mode && <Dialog open onClose={() => setMode(undefined)} aria-label={label} className={styles.itemDialog}>
      <form className={`dialog-form ${styles.itemEditor}`} onSubmit={event => {
        event.preventDefault();
        if (mode === 'delete') work.deleteView();
        else work.saveView(name, mode === 'copy' || mode === 'create');
        setMode(undefined);
      }}>
        <header className="dialog-heading"><h2>{label}</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>{mode === 'delete' ? <p>删除个人视图「{view?.name}」？</p>
          : <label>视图名称<input aria-label="视图名称" value={name} onChange={event => setName(event.target.value)} maxLength={100} autoFocus required /></label>}</div>
        <footer className="dialog-footer"><div className={styles.itemActions}>
          <button type="button" onClick={() => setMode(undefined)}>取消</button>
          <button type="submit" className={styles.primaryButton} disabled={mode !== 'delete' && !name.trim()}>{mode === 'delete' ? '确认删除' : '保存视图'}</button>
        </div></footer>
      </form>
    </Dialog>}
  </>;
}
