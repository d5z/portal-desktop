import { downloadBlob } from '../desktop/renderer/shared/services/attachment-transport';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { type HomeFilePreview as FileData } from '../desktop/shared/home/api';
import {
  HomeFileContent,
  OfficeCover,
} from '../desktop/renderer/home/components/home-file-preview';
import {
  HomeFilePreview,
  staticDocument,
} from '../desktop/renderer/shared/components/being-file-cover';
import { HomeFileAction } from '../desktop/renderer/shared/components/being-files';
import { ChatOverlayRoot } from '../desktop/renderer/shared/components/chat-host';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { deliveryPreview } from '../desktop/renderer/shared/services/delivery-preview';
import { t as common } from '../desktop/renderer/shared/locales/common';
import type { WebConnection } from './connection';
import { appHome, readFile } from './home';
import { t } from './locales';

export function WebFilePreviews({
  connection,
  children,
}: {
  connection: WebConnection;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState<{
    path: string;
    file?: FileData;
    previewOnly?: boolean;
    error?: string;
  }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const previews = useMemo(() => {
    const queue = deliveryPreview(
      {
        preview: (path) => readFile(connection, path, AbortSignal.timeout(30000)),
      },
      false,
    );
    return {
      ...queue,
      browser: true,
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
  async function open(path: string, action = 'preview') {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpened({ path });
    try {
      const blob = await previews.load({ path }, controller.signal);
      const name = path.split('/').pop()!;
      if (controller.signal.aborted) return;
      if (action === 'download') {
        downloadBlob(name, blob);
        setOpened(undefined);
      } else {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (!controller.signal.aborted) setOpened({ path, file: { path, name, bytes } });
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setOpened({ path, error: error instanceof Error ? error.message : t('homeUnavailable') });
    }
  }
  const close = () => {
    request.current?.abort();
    setOpened(undefined);
  };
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
          onClose={close}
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
                {common('downloadOriginal')}
              </button>
            )}
            <button onClick={close} aria-label={common('close')}>
              ×
            </button>
          </header>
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
