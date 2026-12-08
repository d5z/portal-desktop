import { useState } from 'react';
import { Dialog } from '../../shared/components/dialog';
import styles from './work.module.scss';

export function WorkProjectEditor({ choose, create, close, directoryRequired = false }: {
  choose: () => Promise<string | null | undefined>;
  create: (input: { name: string; directory?: string }) => Promise<void>;
  close: () => void;
  directoryRequired?: boolean;
}) {
  const [name, setName] = useState('');
  const [directory, setDirectory] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canCreate = !busy && !!name.trim() && (!directoryRequired || !!directory);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <Dialog open busy={busy} onClose={close} className={styles.itemDialog} aria-labelledby="work-project-editor-title">
    <form className={`dialog-form ${styles.itemEditor}`} onSubmit={event => {
      event.preventDefault();
      if (canCreate) void perform(async () => {
        await create({ name: name.trim(), ...(directory && { directory }) });
        close();
      });
    }}>
      <header className="dialog-heading"><h2 id="work-project-editor-title">新建项目</h2></header>
      <div className={`dialog-body ${styles.itemEditorBody}`}>
        <label>项目名称<input autoFocus required maxLength={200} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <fieldset className={styles.projectDirectoryField}>
          <legend>{directoryRequired ? '关联执行文件夹（必选）' : '关联文件夹（可选）'}</legend>
          {directory && <p>{directory}</p>}
          <div className={styles.itemActions}>
            <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void perform(async () => {
              const selected = await choose();
              if (!selected) return;
              setDirectory(selected);
              setName(previous => previous.trim() ? previous : (selected.split(/[\\/]/).filter(Boolean).at(-1) || selected).slice(0, 200));
            })}>{directory ? '更换文件夹' : '选择文件夹'}</button>
            {directory && <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setDirectory('')}>移除关联</button>}
          </div>
        </fieldset>
        {error && <p className={styles.itemError} role="alert">{error}</p>}
      </div>
      <footer className="dialog-footer">
        <div className={styles.itemActions}>
          <button type="button" className={styles.secondaryButton} disabled={busy} onClick={close}>取消</button>
          <button type="submit" className={styles.primaryButton} disabled={!canCreate}>创建项目</button>
        </div>
      </footer>
    </form>
  </Dialog>;
}
