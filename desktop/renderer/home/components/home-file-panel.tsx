import { t } from '../../locales/home';
import { t as common } from '../../shared/locales/common';
import { DeliveryVersionNotice } from '../../shared/components/being-file-cover';
import { DrawerPresence } from '../../shared/components/workspace-drawer';
import { MAX_HOME_PREVIEW, homePreviewTooLarge } from '../../../shared/home/api';
import { lazy, Suspense, useState } from 'react';
import { FilePreviewPanel, FilePreviewModes } from '../../preview/components/file-preview-panel';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { useModel } from '../../shared/hooks/use-model';
import type { HomeLibrary } from '../models/home-library';
import styles from './home-library.module.scss';
const FileContent = lazy(() =>
  import('./home-file-preview').then((module) => ({ default: module.HomeFileContent })),
);
/** The library and conversation receipts share one preview and download surface. */
export function HomeFilePanel({
  store,
  openerPort,
  dialog,
}: {
  store: HomeLibrary;
  openerPort?: MessagePort;
  dialog?: HTMLDialogElement | null;
}) {
  const model = useModel(store);
  return (
    <DrawerPresence open={!!model.selected}>
      {model.selected && (
        <SelectedFilePanel
          key={model.selected.path}
          model={model}
          openerPort={openerPort}
          dialog={dialog}
        />
      )}
    </DrawerPresence>
  );
}
function SelectedFilePanel({
  model,
  openerPort,
  dialog,
}: {
  model: HomeLibrary;
  openerPort?: MessagePort;
  dialog?: HTMLDialogElement | null;
}) {
  const [source, setSource] = useState(false);
  const selected = model.selected!;
  if (selected.type === 'directory')
    return (
      <FilePreviewPanel
        portal={dialog ?? true}
        name={selected.name}
        path={selected.path}
        onClose={() => model.closePreview()}
        openerPort={openerPort}
      >
        <div className={styles.directoryPreview}>
          {model.loading ? (
            <p role="status">{t('loadingFile')}</p>
          ) : model.error ? (
            <div role="alert">
              {model.error}
              <button type="button" onClick={() => void model.retry()}>
                {model.failedDownload ? t('retryDownload') : t('retryPreview')}
              </button>
            </div>
          ) : !model.entries.length ? (
            <p>{t('thisFolderIsEmpty')}</p>
          ) : (
            model.entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                onClick={() =>
                  entry.type === 'directory'
                    ? model.showDirectory(entry.path)
                    : void model.open(entry)
                }
              >
                <Icon
                  name={entry.type === 'directory' ? 'lucide-folder' : 'chat-file'}
                  width={18}
                  height={18}
                />
                {entry.name}
              </button>
            ))
          )}
        </div>
      </FilePreviewPanel>
    );
  const extension = selected.name.split('.').pop()?.toLowerCase() || '';
  return (
    <FilePreviewPanel
      portal={dialog ?? true}
      name={selected.name}
      path={selected.path}
      onClose={() => model.closePreview()}
      openerPort={openerPort}
      actions={
        <>
          {model.preview && (
            <FilePreviewModes extension={extension} source={source} onChange={setSource} />
          )}
          <IconButton
            className="file-preview-icon"
            label={selected.read ? common('downloadCurrent') : t('downloadFile')}
            disabled={model.busy || model.previewDownloadBlocked}
            onClick={() => void model.download(selected.path, false, selected.sha256)}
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
        </>
      }
    >
      {model.preview && <DeliveryVersionNotice file={model.preview} />}
      {model.error && (
        <p className={styles.previewFeedback} role="alert">
          {model.error}
          {model.failedDownload && (
            <button type="button" onClick={() => void model.retry()}>
              {t('retryDownload')}
            </button>
          )}
        </p>
      )}
      {model.previewWarning && (
        <p className={styles.previewFeedback} role="alert">
          {model.previewWarning}
        </p>
      )}
      {model.notice && (
        <p className={styles.previewFeedback} role="status">
          {model.notice}
        </p>
      )}
      {selected.size > MAX_HOME_PREVIEW ? (
        <p className={styles.previewFeedback} role="status">
          {homePreviewTooLarge()}
        </p>
      ) : model.previewLoading ? (
        <div className={styles.previewLoading} role="status">
          <span aria-hidden="true" />
          <span>{t('loadingFile')}</span>
        </div>
      ) : model.previewError ? (
        <div className={styles.previewFeedback} role="alert">
          <p>{model.previewError}</p>
          <button type="button" onClick={() => void model.open(selected, !!model.previewWarning)}>
            {t('retryPreview')}
          </button>
        </div>
      ) : (
        model.preview && (
          <Suspense
            fallback={
              <div className={styles.previewLoading} role="status">
                <span aria-hidden="true" />
                <span>{t('loadingPreview')}</span>
              </div>
            }
          >
            <FileContent
              key={model.preview.changedTo ?? model.preview.deliveredSha256 ?? model.preview.path}
              file={model.preview}
              source={source}
            />
          </Suspense>
        )
      )}
    </FilePreviewPanel>
  );
}
