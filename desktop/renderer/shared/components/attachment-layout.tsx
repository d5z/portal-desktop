import { isValidElement, useState, type ReactNode } from 'react';
import { t } from '../locales/common';
import styles from './being-files.module.scss';

export function AttachmentRows({ rows }: { rows: ReactNode[] }) {
  const [expanded, setExpanded] = useState(false);
  if (rows.length <= 5) return rows;
  return (
    <>
      {expanded ? rows : rows.slice(0, 4)}
      <button
        type="button"
        className={styles.remaining}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? t('collapse') : t('remainingFiles', { count: rows.length - 4 })}
      </button>
    </>
  );
}

export function PhotoGrid({
  photos,
  keepHidden = false,
}: {
  photos: ReactNode[];
  keepHidden?: boolean;
}) {
  // Legacy frames still need mounted providers to register blobs with the shell.
  return (
    <div className="photo-grid" data-count={photos.length}>
      {(keepHidden ? photos : photos.slice(0, 4)).map((photo, index) => (
        <div
          key={isValidElement(photo) ? photo.key : index}
          className="photo-cell"
          inert={index >= 4}
        >
          {photo}
          {index === 3 && photos.length > 4 && (
            <span className="show-more-images">+{photos.length - 4}</span>
          )}
        </div>
      ))}
    </div>
  );
}
