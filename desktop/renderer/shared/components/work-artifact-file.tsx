import type { WorkFileReference } from '../../../shared/work/domain';
import { WorkIcon } from '../icons/work-icon';
import { FileTypeIcon } from './file-type-icon';
import { LocalFileLink } from './local-file-link';
import styles from './work-artifact-file.module.scss';

export function workFileTarget(file: WorkFileReference, historical = false) {
  return !historical && file.source && file.source !== file.path
    ? { path: file.source, snapshotPath: file.path, snapshotUrl: file.snapshotUrl }
    : { path: file.path, snapshotUrl: file.snapshotUrl };
}

export function WorkArtifactFile({
  file,
  showIndicator = true,
  historical,
}: {
  file: WorkFileReference;
  historical?: boolean;
  showIndicator?: boolean;
}) {
  return (
    <div className={styles.file}>
      <LocalFileLink
        {...workFileTarget(file, historical)}
        indicator={showIndicator ? <WorkIcon name="open" width="14" height="14" /> : null}
        unavailable={(reason) => <small className={styles.unavailable}>{reason}</small>}
      >
        <span className={styles.icon}>
          <FileTypeIcon path={file.name} compact />
        </span>
        <span className={styles.name} title={file.name}>
          {file.name}
        </span>
      </LocalFileLink>
    </div>
  );
}
