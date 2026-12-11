import type { WorkDeliveryFile } from '../../../shared/work';
import { WorkIcon } from '../icons/work-icon';
import { LocalFileLink } from './local-file-link';
import styles from './work-artifact-file.module.scss';

export function WorkArtifactFile({ file }: { file: Pick<WorkDeliveryFile, 'path' | 'name'> }) {
  return <div className={styles.file}>
    <LocalFileLink path={file.path} indicator={<WorkIcon name="open" width="14" height="14" />}
      unavailable={reason => <small className={styles.unavailable}>{reason}</small>}>
      <span className={styles.icon}><WorkIcon name="file" width="20" height="20" /></span>
      <span className={styles.name} title={file.name}>{file.name}</span>
    </LocalFileLink>
  </div>;
}
