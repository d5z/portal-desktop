import type { WorkDeliveryFile } from '../../../shared/work/domain';
import { WorkIcon } from '../icons/work-icon';
import { FileTypeIcon } from './file-type-icon';
import { LocalFileLink } from './local-file-link';
import styles from './work-artifact-file.module.scss';

export function WorkArtifactFile({
  file,
  showIndicator = true,
}: {
  file: Pick<WorkDeliveryFile, 'path' | 'name'>;
  showIndicator?: boolean;
}) {
  return (
    <div className={styles.file}>
      <LocalFileLink
        path={file.path}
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
