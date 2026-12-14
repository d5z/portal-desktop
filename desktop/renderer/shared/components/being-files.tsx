import { t } from '../locales/common';
import { ErrorIndicator } from './error-indicator';
import { createContext, useContext, type ReactNode } from 'react';
import type { BeingFiles } from '../../../shared/files/being';
import { Icon } from '../icons/icon';
import { IconButton } from './icon-button';
import { FileCard } from './file-card';
import { ChatActionMenu } from './chat-action-menu';
import cardStyles from './file-card.module.scss';
import styles from './being-files.module.scss';

export const HomeFileAction = createContext<
  ((path: string, action?: 'preview' | 'download') => void) | undefined
>(undefined);

export function HomeFileLink({ path, children }: { path?: string; children: ReactNode }) {
  const open = useContext(HomeFileAction);
  return (
    <button
      type="button"
      className={styles.link}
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
  const desktop = document.documentElement.dataset.chatHost === 'desktop';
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
  return (
    <div className={styles.files} data-slot="delivered-files" aria-label={t('deliveredFiles')}>
      {receipt.files!.map((file, index) => (
        <FileCard
          key={`${file.path}:${index}`}
          path={file.path}
          name={file.name}
          size={file.size}
          disabled={!open}
          title={[file.path, file.caption, open ? t('clickToPreview') : t('openInTheDesktopClient')]
            .filter(Boolean)
            .join('\n')}
          onOpen={() => open?.(file.path)}
        >
          {open &&
            (desktop ? (
              <ChatActionMenu
                className={cardStyles.download}
                label={t('fileActionsForName', { name: file.name })}
              >
                <button type="button" role="menuitem" onClick={() => open(file.path, 'download')}>
                  <Icon name="chat-download" />
                  {t('downloadOriginal')}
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
      ))}
      {!open && <p className={styles.unavailable}>{t('openInTheDesktopClient')}</p>}
    </div>
  );
}
