import { t } from '../locales/common';
import type { ComponentProps, ReactNode } from 'react';
import { FileTypeIcon } from './file-type-icon';
import { FileName } from './file-name';
import { formatBytes } from '../lib/format-bytes';
import styles from './file-card.module.scss';

export type FileCardMenu = Pick<
  ComponentProps<'button'>,
  'aria-haspopup' | 'aria-keyshortcuts' | 'onContextMenu' | 'onKeyDown'
>;

/** One visual card; the caller chooses the local or cloud file channel. */
export function FileCard({
  path,
  name,
  size,
  metadataPrefix,
  sha256,
  title,
  disabled,
  localPath,
  copyPath,
  className = '',
  layout,
  openLabel,
  onPointerEnter,
  menu,
  onOpen,
  children,
}: {
  path: string;
  name: string;
  size?: number;
  metadataPrefix?: string;
  sha256?: string;
  title: string;
  disabled?: boolean;
  /** null reserves a local card without exposing an unverified path to the context menu. */
  localPath?: string | null;
  copyPath?: string;
  layout?: 'list';
  openLabel?: string;
  onPointerEnter?: () => void;
  menu?: FileCardMenu;
  className?: string;
  onOpen: () => void;
  children?: ReactNode;
}) {
  const extension =
    path.split(/[\\/]/).pop()!.split('.').slice(1).pop()?.toUpperCase() || t('file');
  return (
    <span className={`${styles.file} ${className}`} data-slot="file-card" data-layout={layout}>
      <button
        type="button"
        className={styles.open}
        data-slot="file-card-open"
        disabled={disabled}
        data-local-file={localPath}
        data-copy-local-path={copyPath}
        aria-label={openLabel || t('previewFileName', { name })}
        title={title}
        onPointerEnter={onPointerEnter}
        onClick={onOpen}
        {...menu}
      >
        <FileTypeIcon
          path={layout === 'list' ? name : path}
          compact={layout === 'list'}
          glyph={
            !layout &&
            (localPath !== undefined || document.documentElement.dataset.chatHost === 'desktop')
              ? 'chat-file'
              : undefined
          }
        />
        <span className={styles.details}>
          <FileName name={name} />
          {layout !== 'list' && (
            <span className={styles.metadata}>
              {metadataPrefix && `${metadataPrefix} · `}
              {sha256 && `${sha256.slice(0, 8)} · `}
              {extension}
              {size !== undefined && ` · ${formatBytes(size)}`}
            </span>
          )}
        </span>
      </button>
      {children}
    </span>
  );
}
