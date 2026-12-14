import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useRef, useState } from 'react';
import { Dialog } from '../../shared/components/dialog';
import { WorkButton } from '../components/controls';
import styles from '../work.module.scss';

type ProjectEditorProps = { close: () => void } & (
  | {
      choose: () => Promise<string | null | undefined>;
      create: (input: { name: string; directory?: string }) => Promise<void>;
      directoryRequired?: boolean;
    }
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
    try {
      await action();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      operationPending.current = false;
      setActive(undefined);
    }
  };
  return (
    <Dialog
      open
      busy={busy}
      onClose={close}
      className={`${styles.itemDialog} ${styles.standardDialog}`}
      aria-labelledby="work-project-editor-title"
    >
      <form
        className={`dialog-form ${styles.itemEditor}`}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
            event.preventDefault();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (canCreate)
            void perform('create', async () => {
              if (creating)
                await props.create({ name: name.trim(), ...(directory && { directory }) });
              else await props.rename(name.trim());
              close();
            });
        }}
      >
        <header className="dialog-heading">
          <h2 id="work-project-editor-title">{creating ? t('newProject') : t('renameProject')}</h2>
        </header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>
            {t('projectName')}
            <input
              className={styles.textField}
              autoFocus
              required
              maxLength={200}
              placeholder={t('enterProjectName')}
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {creating && (
            <fieldset className={styles.projectDirectoryField}>
              {directoryRequired && <legend>{t('linkAWorkingFolderRequired')}</legend>}
              {directory && <p>{directory}</p>}
              <div className={styles.itemActions}>
                <WorkButton
                  icon="folder"
                  variant={directoryRequired ? 'secondary' : 'ghost'}
                  pending={active === 'directory'}
                  disabled={busy}
                  onClick={() =>
                    void perform('directory', async () => {
                      const selected = await props.choose();
                      if (!selected) return;
                      setDirectory(selected);
                      setName((previous) =>
                        previous.trim()
                          ? previous
                          : (selected.split(/[\\/]/).filter(Boolean).at(-1) || selected).slice(
                              0,
                              200,
                            ),
                      );
                    })
                  }
                >
                  {directory ? t('changeFolder') : t('chooseFolder')}
                </WorkButton>
                {directory && (
                  <WorkButton disabled={busy} onClick={() => setDirectory('')}>
                    {t('unlinkFolder')}
                  </WorkButton>
                )}
              </div>
            </fieldset>
          )}
          {error && (
            <p className={styles.itemError} role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="dialog-footer">
          <div className={styles.itemActions}>
            <WorkButton variant="secondary" disabled={busy} onClick={close}>
              {commonText('cancel')}
            </WorkButton>
            <WorkButton
              type="submit"
              variant="primary"
              icon={creating ? 'add' : 'edit'}
              pending={active === 'create'}
              disabled={!canCreate}
              disabledReason={
                !name.trim()
                  ? t('enterAProjectName')
                  : directoryRequired && !directory
                    ? t('chooseAWorkingFolder')
                    : undefined
              }
            >
              {creating ? t('createProject') : t('saveName')}
            </WorkButton>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}
