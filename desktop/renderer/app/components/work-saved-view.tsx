import { useState, type MouseEvent, type ReactNode } from 'react';
import { Icon } from '../../shared/icons/icon';
import { Dialog } from '../../shared/components/dialog';
import type { WorkModel } from '../models/work';
import { defaultWorkTaskView } from '../models/work-task-view';
import styles from './work.module.scss';

export function WorkSavedViewControls({ work, available, children }: {
  work: WorkModel; available: boolean; children: (actions: ReactNode) => ReactNode;
}) {
  const [mode, setMode] = useState<'create' | 'rename' | 'copy' | 'delete'>();
  const [name, setName] = useState('');
  const view = work.savedView;
  const options = work.taskViewSettings;
  const defaults = defaultWorkTaskView(work.taskView);
  const configured = options.query.trim() || options.archive || options.layout === 'board' || options.topology ||
    options.boardGroup !== defaults.boardGroup || options.group !== defaults.group || options.sort !== defaults.sort || options.manualOrder.length ||
    Object.values(options.filters).some(values => values?.length) || options.columns.join() !== defaults.columns.join();
  const label = mode === 'delete' ? '删除视图' : mode === 'rename' ? '重命名视图' : mode === 'copy' ? '复制视图' : '另存为视图';
  const closeMenu = (event: MouseEvent<HTMLButtonElement>) => event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
  const open = (next: NonNullable<typeof mode>, event: MouseEvent<HTMLButtonElement>) => {
    closeMenu(event);
    setMode(next);
    setName(next === 'copy' ? view!.name + ' 副本' : next === 'rename' ? view!.name : '');
  };
  const actions = available && (view || configured) ? <div className={styles.displayViewActions}>
    {view ? <>
      {work.savedViewDirty && <>
        <span role="status">未保存变更</span>
        <button type="button" onClick={event => { closeMenu(event); work.saveView(); }}>保存变更</button>
        <button type="button" onClick={event => { closeMenu(event); work.restoreView(); }}>恢复已保存配置</button>
      </>}
      <button type="button" onClick={event => open('rename', event)}>重命名视图</button>
      <button type="button" onClick={event => open('copy', event)}>复制视图</button>
      <button type="button" onClick={event => open('delete', event)}>删除视图</button>
    </> : <button type="button" onClick={event => open('create', event)}>
      <Icon name="lucide-plus" width="14" height="14" />另存为视图
    </button>}
  </div> : null;
  return <>
    {children(actions)}
    {mode && <Dialog open onClose={() => setMode(undefined)} aria-label={label} className={styles.itemDialog}>
      <form className={`dialog-form ${styles.itemEditor}`} onSubmit={event => {
        event.preventDefault();
        if (mode === 'delete') work.deleteView();
        else if (mode === 'rename') work.renameView(name);
        else work.saveView(name, true);
        setMode(undefined);
      }}>
        <header className="dialog-heading"><h2>{label}</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>{mode === 'delete' ? <p>删除视图「{view?.name}」？任务会保留。</p>
          : <>
            {(mode === 'create' || mode === 'copy') && <p className={styles.hint}>保存当前搜索、筛选和显示方式，之后可从侧栏打开。</p>}
            <label>视图名称<input aria-label="视图名称" value={name} onChange={event => setName(event.target.value)} maxLength={100} autoFocus required /></label>
          </>}</div>
        <footer className="dialog-footer"><div className={styles.itemActions}>
          <button type="button" onClick={() => setMode(undefined)}>取消</button>
          <button type="submit" className={styles.primaryButton} disabled={mode !== 'delete' && !name.trim()}>{mode === 'delete' ? '确认删除' : '保存视图'}</button>
        </div></footer>
      </form>
    </Dialog>}
  </>;
}
