import { downloadBlob } from '../desktop/renderer/shared/services/attachment-transport';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  HomeFileContent,
  OfficeCover,
} from '../desktop/renderer/home/components/home-file-preview';
import {
  HomeFilePreview,
  DeliveryVersionNotice,
  staticDocument,
} from '../desktop/renderer/shared/components/being-file-cover';
import { HomeFileAction } from '../desktop/renderer/shared/components/being-files';
import { ChatOverlayRoot } from '../desktop/renderer/shared/components/chat-host';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import {
  deliveryPreview,
  type DeliveryPreview,
  type DeliveryVersion,
} from '../desktop/renderer/shared/services/delivery-preview';
import { t as common } from '../desktop/renderer/shared/locales/common';
import type { WebConnection } from './connection';
import { appHome, appIdentity, fileOwner, readFile } from './home';
import { t } from './locales';

export function WebFilePreviews({
  connection,
  children,
}: {
  connection: WebConnection;
  children: ReactNode;
}) {
  const identityKey = JSON.stringify([
    connection.endpoint,
    connection.portalAccount?.portal.api,
    connection.portalAccount?.user,
    connection.beingId,
  ]);
  return (
    <PreviewSession key={identityKey} connection={connection}>
      {children}
    </PreviewSession>
  );
}

function PreviewSession({
  connection,
  children,
}: {
  connection: WebConnection;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState<{
    path: string;
    file?: DeliveryPreview;
    previewOnly?: boolean;
    error?: string;
  }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const previews = useMemo(() => {
    const session = {};
    const queue = deliveryPreview({
      preview: (path) => readFile(connection, path, AbortSignal.timeout(30000), undefined, session),
      checkFileAccess: async (signal) => fileOwner(await appIdentity(connection, signal)),
      onInvalidate: () =>
        setOpened((current) =>
          current?.file && current.previewOnly === undefined ? undefined : current,
        ),
    });
    return {
      ...queue,
      browser: true,
      closePreview() {
        request.current?.abort();
        setOpened(undefined);
      },
      async openAttachment(name: string, blob: Blob, signal: AbortSignal, previewOnly = false) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (signal.aborted) return;
        request.current?.abort();
        setOpened({ path: name, previewOnly, file: { name, bytes, path: name } });
      },
      OfficeCover,
      scope: connection.endpoint,
      identityKey: connection.name,
      showDirectory: () => window.open(appHome(connection), '_blank', 'noopener,noreferrer'),
    };
  }, [connection]);
  async function open(path: string, action = 'preview', version?: DeliveryVersion) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpened({ path });
    try {
      if (action === 'download') {
        const { blob } = await previews.load({ path }, controller.signal);
        if (controller.signal.aborted) return;
        downloadBlob(path.split('/').pop()!, blob);
        setOpened(undefined);
      } else {
        const file = await previews.open(path, version, controller.signal);
        if (!controller.signal.aborted) setOpened({ path, file });
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setOpened({ path, error: error instanceof Error ? error.message : t('homeUnavailable') });
    }
  }
  return (
    <>
      <ChatOverlayRoot.Provider value={document.getElementById('root')}>
        <HomeFilePreview.Provider value={previews}>
          <HomeFileAction.Provider value={open}>{children}</HomeFileAction.Provider>
        </HomeFilePreview.Provider>
      </ChatOverlayRoot.Provider>
      {opened && (
        <Dialog
          open
          onClose={previews.closePreview}
          className="web-file-dialog"
          aria-labelledby="web-preview-title"
        >
          <header>
            <strong id="web-preview-title">{opened.path.split('/').pop()}</strong>
            {opened.file && !opened.previewOnly && (
              <button
                onClick={() => {
                  downloadBlob(opened.file!.name, new Blob([new Uint8Array(opened.file!.bytes)]));
                }}
              >
                {opened.file.changedTo || opened.file.currentOnly
                  ? common('downloadCurrentVersion')
                  : common('downloadOriginal')}
              </button>
            )}
            <button onClick={previews.closePreview} aria-label={common('close')}>
              ×
            </button>
          </header>
          {opened.file && <DeliveryVersionNotice file={opened.file} />}
          <div className="client-file-viewer">
            {opened.error ? (
              <div role="alert">
                <p>{opened.error}</p>
                <a href={appHome(connection)} target="_blank" rel="noreferrer">
                  {t('openHome')} ↗
                </a>
              </div>
            ) : !opened.file ? (
              <p role="status">{t('connecting')}</p>
            ) : /\.html?$/i.test(opened.file.name) ? (
              <iframe
                sandbox=""
                referrerPolicy="no-referrer"
                title={opened.file.name}
                srcDoc={staticDocument(new TextDecoder().decode(opened.file.bytes), false, true)}
              />
            ) : (
              <HomeFileContent file={opened.file} source={false} />
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
