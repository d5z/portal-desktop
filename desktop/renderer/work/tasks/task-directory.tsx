import {
  workDirectoryMode,
  worktreeFolderName,
  type WorkItem,
  type WorkItemFields,
} from '../../../shared/work/domain';
import type { WorkSnapshot } from '../../../shared/work/types';
import { t } from '../../locales/work';
import styles from '../work.module.scss';

export function TaskDirectory({
  workspace,
  project,
  fields,
  item,
}: {
  workspace: WorkSnapshot['workspace'];
  project?: string;
  fields: WorkItemFields;
  item?: WorkItem;
}) {
  const actual = item?.executionDirectory;
  const mode = workDirectoryMode(fields, project, actual);
  const source =
    actual?.source ??
    (mode === 'isolated'
      ? 'worktree'
      : mode === 'shared'
        ? 'project'
        : workspace?.custom
          ? 'custom'
          : 'portal');
  const label = {
    worktree: t('separateGitWorktree'),
    project: t('sharedProjectFolder'),
    managed: t('managedFolder'),
    custom: t('workWorkspace'),
    portal: t('portalDefault'),
  }[source];
  let directory = actual?.directory || item?.workspace?.directory;
  if (!directory) {
    const root = mode === 'managed' ? workspace?.managedRoot : project;
    if (!root) return null;
    const separator = root.includes('\\') ? '\\' : '/';
    const parent = mode === 'isolated' ? root + separator + worktreeFolderName : root;
    directory =
      source === 'project'
        ? root
        : item
          ? parent + separator + item.id
          : t('taskSubfolder', { root: parent });
  }
  return (
    <p className={styles.hint} data-task-directory="">
      {actual ? t('actualDirectory') : t('expectedDirectory')} · {label}
      <br />
      <bdi>{directory}</bdi>
    </p>
  );
}
