import { useRef, useState } from 'react';
import { Dialog } from '../../shared/components/dialog';
import { WorkButton } from '../components/button';
import styles from '../work.module.scss';

type ProjectEditorProps = { close: () => void } & (
  { choose: () => Promise<string | null | undefined>; create: (input: { name: string; directory?: string }) => Promise<void>; directoryRequired?: boolean }
  | { initialName: string; rename: (name: string) => Promise<void> }
);

export function WorkProjectEditor(props: ProjectEditorProps) {
  const { close } = props;
  const creating = 'create' in props;
  const directoryRequired = creating && props.directoryRequired;
  const [name, setName] = useState(creating ? '' : props.initialName);
  const [directory, setDirectory] = useState('');
  const operationPending = useRef(false);
  const [active, setActive] = useState<'directory' | 'create'>();
  const [error, setError] = useState('');
  const busy = active !== undefined;
  const canCreate = !busy && !!name.trim() && (!directoryRequired || !!directory);
  const perform = async (kind: 'directory' | 'create', action: () => Promise<void>) => {
    if (operationPending.current) return;
    operationPending.current = true;
    setActive(kind);
    setError('');
    try { await action(); }
    catch (error) { setError((error as Error).message); }
    finally {
      operationPending.current = false;
      setActive(undefined);
    }
  };
  return <Dialog open busy={busy} onClose={close} className={`${styles.itemDialog} ${styles.standardDialog}`} aria-labelledby="work-project-editor-title">
    <form className={`dialog-form ${styles.itemEditor}`} onKeyDown={event => {
      if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
    }} onSubmit={event => {
      event.preventDefault();
      if (canCreate) void perform('create', async () => {
        if (creating) await props.create({ name: name.trim(), ...(directory && { directory }) });
        else await props.rename(name.trim());
        close();
      });
    }}>
      <header className="dialog-heading"><h2 id="work-project-editor-title">{creating ? '新建项目' : '重命名项目'}</h2></header>
      <div className={`dialog-body ${styles.itemEditorBody}`}>
        <label>项目名称<input className={styles.textField} autoFocus required maxLength={200} placeholder="输入项目名称" value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        {creating && <fieldset className={styles.projectDirectoryField}>
          {directoryRequired && <legend>关联执行文件夹（必选）</legend>}
          {directory && <p>{directory}</p>}
          <div className={styles.itemActions}>
            <WorkButton icon="folder" variant={directoryRequired ? 'secondary' : 'ghost'} pending={active === 'directory'} disabled={busy} onClick={() => void perform('directory', async () => {
              const selected = await props.choose();
              if (!selected) return;
              setDirectory(selected);
              setName(previous => previous.trim() ? previous : (selected.split(/[\\/]/).filter(Boolean).at(-1) || selected).slice(0, 200));
            })}>{directory ? '更换文件夹' : '选择文件夹'}</WorkButton>
            {directory && <WorkButton disabled={busy} onClick={() => setDirectory('')}>移除关联</WorkButton>}
          </div>
        </fieldset>}
        {error && <p className={styles.itemError} role="alert">{error}</p>}
      </div>
      <footer className="dialog-footer">
        <div className={styles.itemActions}>
          <WorkButton variant="secondary" disabled={busy} onClick={close}>取消</WorkButton>
          <WorkButton type="submit" variant="primary" icon={creating ? "add" : "edit"} pending={active === 'create'} disabled={!canCreate}
            disabledReason={!name.trim() ? '请输入项目名称' : directoryRequired && !directory ? '请选择执行文件夹' : undefined}>{creating ? '创建项目' : '保存名称'}</WorkButton>
        </div>
      </footer>
    </form>
  </Dialog>;
}
