import {
  workDirectoryMode,
  worktreeFolderName,
  type WorkItem,
  type WorkItemFields,
} from '../../../shared/work/domain';
import type { WorkSnapshot } from '../../../shared/work/types';
import { t } from '../../locales/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkIconButton } from '../components/controls';
import styles from '../work.module.scss';

export function taskDirectory(
  workspace: WorkSnapshot['workspace'],
  project: string | undefined,
  fields: WorkItemFields,
  item?: WorkItem,
) {
  const actual = item?.executionDirectory;
  const mode = workDirectoryMode(fields, project, actual);
  let directory = actual?.directory || item?.workspace?.directory;
  if (!directory) {
    const root = mode === 'managed' ? workspace?.managedRoot : project;
    if (!root) return;
    const separator = root.includes('\\') ? '\\' : '/';
    const parent = mode === 'isolated' ? root + separator + worktreeFolderName : root;
    directory =
      mode === 'shared'
        ? root
        : item
          ? parent + separator + item.id
          : t('taskSubfolder', { root: parent });
  }
  return {
    label: actual ? t('actualDirectory') : t('expectedDirectory'),
    directory,
    name:
      mode === 'isolated'
        ? item?.workspace?.branch || t('separateGitWorktree')
        : mode === 'managed' &&
            (!actual || actual.source === 'portal' || actual.source === 'managed')
          ? t('dedicatedTaskFolder')
          : undefined,
  };
}

export function TaskDirectoryPath({ name, directory }: { name: string; directory: string }) {
  return (
    <details data-task-directory="" className={styles.routeFolder} key={directory}>
      <summary className={styles.detailDisclosure} title={directory}>
        <WorkIcon name="folder" width="16" height="16" />
        <span>{name}</span>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      <p>
        <bdi>{directory}</bdi>
      </p>
    </details>
  );
}

export function TaskDirectoryRow({
  label,
  directory,
  name,
  copyDirectory,
  copyLabel,
}: {
  label: string;
  directory: string;
  name?: string;
  copyDirectory: (directory: string) => void;
  copyLabel: string;
}) {
  return (
    <div data-task-folder="">
      <dt>{label}</dt>
      <dd>
        <TaskDirectoryPath
          directory={directory}
          name={name || directory.split(/[\\/]/).filter(Boolean).at(-1) || directory}
        />
      </dd>
      <dd className={styles.routeAction}>
        <WorkIconButton
          compact
          icon="copy"
          label={copyLabel}
          onClick={() => copyDirectory(directory)}
        />
      </dd>
    </div>
  );
}
