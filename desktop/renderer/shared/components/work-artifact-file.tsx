import type { WorkDeliveryFile } from '../../../shared/work';
import { FileTypeIcon } from './file-type-icon';
import { LocalFileLink } from './local-file-link';
import styles from './work-artifact-file.module.scss';

export function WorkArtifactFile({ file }: { file: Pick<WorkDeliveryFile, 'path' | 'name'> }) {
  return <div className={styles.file}>
    <LocalFileLink path={file.path} showIndicator={false}>
      <FileTypeIcon path={file.name} compact />
      <span className={styles.name} title={file.name}>{file.name}</span>
    </LocalFileLink>
  </div>;
}
