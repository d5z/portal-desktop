import { AttachmentRows } from './attachment-layout';
import { DeliveryCard } from './delivery-card';
import { DeliveryImages } from './delivery-images';
import generating from '../assets/delivery/generating.svg';
import { MAX_HOME_PREVIEW } from '../../../shared/home/api';
import { HomeFilePreview } from './being-file-cover';
import { ChatOverlayRoot } from './chat-host';
import { t } from '../locales/common';
import { ErrorIndicator } from './error-indicator';
import { createContext, useContext, type ReactNode } from 'react';
import type { BeingFiles } from '../../../shared/files/being';
import type { DeliveryVersion } from '../services/delivery-preview';
import { Icon } from '../icons/icon';
import { IconButton } from './icon-button';
import { FileCard } from './file-card';
import { ChatActionMenu } from './chat-action-menu';
import cardStyles from './file-card.module.scss';
import styles from './being-files.module.scss';

export type OpenHomeFile = (
  path: string,
  action?: 'preview' | 'download' | 'reveal',
  version?: DeliveryVersion,
) => void;
export const HomeFileAction = createContext<OpenHomeFile | undefined>(undefined);

export function HomeFileLink({ path, children }: { path?: string; children: ReactNode }) {
  const open = useContext(HomeFileAction);
  return (
    <button
      type="button"
      className={styles.link}
      data-slot="home-file-link"
      disabled={!path || !open}
      title={
        !path
          ? t('invalidFileAddress')
          : !open
            ? t('openInTheDesktopClient')
            : t('previewInTheClientOnlyYou')
      }
      onClick={() => path && open?.(path)}
    >
      {children}
    </button>
  );
}

export function BeingFilesMessage({
  receipt,
  streaming,
  source,
}: {
  receipt: BeingFiles;
  streaming: boolean;
  source: string;
}) {
  const open = useContext(HomeFileAction);
  const inline = !!useContext(ChatOverlayRoot);
  const previews = useContext(HomeFilePreview);
  const desktop = document.documentElement.dataset.chatHost === 'desktop';
  if (streaming && inline)
    return (
      <div className={styles.generating} role="status">
        <img src={generating} alt="" />
        <span>{t('deliveryGenerating')}</span>
      </div>
    );
  if (streaming)
    return (
      <div className={styles.status} role="status">
        {t('receivingFileDetails')}
      </div>
    );
  if (receipt.error)
    return (
      <div className={styles.status}>
        <ErrorIndicator description={receipt.error} />
        <details>
          <summary>{t('viewRawData')}</summary>
          <pre>{source}</pre>
        </details>
      </div>
    );
  const files = receipt.files!;
  if (inline && previews && open) {
    const photos: typeof files = [];
    const documents: typeof files = [];
    for (const file of files) {
      const image =
        file.content_type !== 'inode/directory' &&
        /\.(png|jpe?g|gif|webp|avif)$/i.test(file.name) &&
        (file.size ?? 0) <= MAX_HOME_PREVIEW;
      (image ? photos : documents).push(file);
    }
    return (
      <div
        className={styles.files}
        key={JSON.stringify([previews.scope, previews.identityKey])}
        data-slot="delivered-files"
        data-inline
        aria-label={t('deliveredFiles')}
      >
        {photos.length > 0 && (
          <DeliveryImages
            key={JSON.stringify(photos.map((f) => [f.path, f.sha256]))}
            files={photos}
            open={open}
          />
        )}
        <AttachmentRows
          rows={documents.map((file, index) => (
            <DeliveryCard
              key={JSON.stringify([file.path, file.sha256, index])}
              file={file}
              open={open}
              compact={documents.length > 2}
              showDirectory={
                file.content_type === 'inode/directory' ? previews.showDirectory : undefined
              }
            />
          ))}
        />
      </div>
    );
  }
  const cards = files.map((file, index) => {
    return (
      <FileCard
        key={JSON.stringify([file.path, file.sha256, index])}
        path={file.path}
        name={file.name}
        size={file.size}
        sha256={file.sha256}
        disabled={!open}
        title={[file.path, file.caption, open ? t('clickToPreview') : t('openInTheDesktopClient')]
          .filter(Boolean)
          .join('\n')}
        onOpen={() =>
          open?.(file.path, 'preview', file.sha256 ? { sha256: file.sha256 } : undefined)
        }
      >
        {open &&
          (desktop ? (
            <ChatActionMenu
              className={cardStyles.download}
              label={t('fileActionsForName', { name: file.name })}
            >
              <button type="button" role="menuitem" onClick={() => open(file.path, 'download')}>
                <Icon name="chat-download" />
                {t(file.sha256 ? 'downloadCurrent' : 'downloadOriginal')}
              </button>
            </ChatActionMenu>
          ) : (
            <IconButton
              className={cardStyles.download}
              label={t('downloadFileName', { name: file.name })}
              title={t('downloadFile')}
              onClick={() => open(file.path, 'download')}
            >
              <Icon
                name="download-wide"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </IconButton>
          ))}
      </FileCard>
    );
  });
  return (
    <div
      className={styles.files}
      data-slot="delivered-files"
      data-inline={inline || undefined}
      aria-label={t('deliveredFiles')}
    >
      {cards}
      {!open && <p className={styles.unavailable}>{t('openInTheDesktopClient')}</p>}
    </div>
  );
}
