import { useContext, useState } from 'react';
import type { BeingFile } from '../../../shared/files/being';
import type { OpenHomeFile } from './being-files';
import { MAX_HOME_PREVIEW } from '../../../shared/home/api';
import { t } from '../locales/common';
import { formatBytes } from '../lib/format-bytes';
import { FileName } from './file-name';
import {
  HomeFilePreview,
  BeingFileCover,
  useDeliveryFile,
  useDeliveryViewport,
} from './being-file-cover';
import { ChatActionMenu } from './chat-action-menu';
import { DeliveryAudio } from './delivery-audio';
import { deliveryGlyph } from '../lib/delivery-glyph';
import external from '../assets/delivery/external.svg';
import styles from './being-files.module.scss';

export function DeliveryCard({
  file,
  open,
  compact,
  origin,
  showDirectory,
}: {
  compact: boolean;
  origin?: string;
  showDirectory?: (path: string) => void;
  file: BeingFile;
  open: OpenHomeFile;
}) {
  const name = origin ? `${file.name} · ${origin}` : file.name;
  const browser = useContext(HomeFilePreview)?.browser;
  const ext = showDirectory ? 'folder' : file.name.split('.').pop()?.toLowerCase() || '';
  const large = (file.size ?? 0) > MAX_HOME_PREVIEW;
  const audio = /^(mp3|wav|m4a|ogg|flac|aac|opus)$/.test(ext);
  const web = ext === 'html' || ext === 'htm';
  const text =
    /^(txt|md|markdown|csv|tsv|json|css|js|ts|tsx|jsx|py|rs|yaml|yml|toml|xml|sh|log|sql)$/.test(
      ext,
    );
  const preview = !large && (web || text || /^(pdf|xlsx|pptx)$/.test(ext));
  const [count, report] = useState<number>();
  const [playing, onPlaying] = useState(false);
  const { ref, visible } = useDeliveryViewport<HTMLDivElement>();
  const { blob, changedTo, error, retry } = useDeliveryFile(
    file,
    !compact && (visible || playing) && (preview || (audio && !large)),
  );
  const failed = error || count === 0;
  const info =
    large || (!preview && !audio)
      ? t('deliverySave')
      : web
        ? t('deliveryWeb')
        : count
          ? t(ext === 'xlsx' ? 'deliverySheets' : text ? 'deliveryLines' : 'deliveryPages', {
              count,
            })
          : ext.toUpperCase();
  const size = file.size ?? blob?.size;
  const metadata = showDirectory
    ? t('deliveryFolder')
    : [info, size === undefined || (web && !large) ? null : formatBytes(size)]
        .filter(Boolean)
        .join(' · ');
  const action = preview ? 'preview' : 'download';
  const version = preview ? { sha256: file.sha256 } : undefined;
  return (
    <div
      className={styles.delivery}
      ref={ref}
      data-compact={compact || undefined}
      data-audio={(!compact && audio && !large) || undefined}
      data-format={ext}
      data-slot="file-card"
    >
      {!compact && audio && !large && !failed && !changedTo ? (
        blob ? (
          <DeliveryAudio
            name={name}
            blob={blob}
            fail={() => {
              report(0);
              onPlaying(false);
            }}
            playing={playing}
            onPlaying={onPlaying}
          />
        ) : (
          <div className={styles.loading}>{name}</div>
        )
      ) : (
        <>
          {!compact &&
            preview &&
            (blob && !failed ? (
              <BeingFileCover blob={blob} file={file} ext={ext} count={count} report={report} />
            ) : (
              <div className={styles.cover}>
                {changedTo && <span className={styles.changed}>{t('deliveryChanged')}</span>}
              </div>
            ))}
          <button
            type="button"
            className={styles.row}
            data-slot="file-card-open"
            title={[file.caption || name, file.sha256].filter(Boolean).join('\n')}
            onClick={() =>
              showDirectory ? showDirectory(file.path) : open(file.path, action, version)
            }
          >
            <img alt="" src={deliveryGlyph(ext)} />
            <span>
              <FileName name={file.name} title={name} />
              <small>
                {origin && `${origin} · `}
                {file.sha256 && !showDirectory && `${file.sha256.slice(0, 8)} · `}
                {changedTo && !preview
                  ? t('deliveryChanged')
                  : failed
                    ? t('deliveryFailed')
                    : metadata}
              </small>
            </span>
            {!compact &&
              !failed &&
              (preview ? (
                <span className={styles.open}>
                  {changedTo ? t('deliveryCurrent') : text ? t('deliveryExpand') : t('open')}
                </span>
              ) : (
                <img alt="" src={external} />
              ))}
          </button>
          {failed && (
            <button
              type="button"
              className={styles.retry}
              onClick={() => {
                report(undefined);
                retry();
              }}
            >
              {t('retry')}
            </button>
          )}
        </>
      )}
      {!showDirectory && (
        <ChatActionMenu className={styles.more} label={t('fileActionsForName', { name })}>
          <button type="button" role="menuitem" onClick={() => open(file.path, 'download')}>
            {t(file.sha256 ? 'downloadCurrent' : 'downloadOriginal')}
          </button>
          {!browser && (
            <button type="button" role="menuitem" onClick={() => open(file.path, 'reveal')}>
              {t('deliveryReveal')}
            </button>
          )}
        </ChatActionMenu>
      )}
    </div>
  );
}
