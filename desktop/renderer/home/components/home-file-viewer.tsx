import { deliveryPreview, type DeliveryVersion } from '../../shared/services/delivery-preview';
import { OfficeCover } from './home-file-preview';
import { HomeFilePreview } from '../../shared/components/being-file-cover';
import { t } from '../../locales/home';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { homeConnectorResources } from '../../shared/services/home-connector-resources';
import {
  ConnectorResourceAction,
  workspaceCopyDeletionPrompt,
} from '../../shared/components/connector-workspace-file';
import { useCallback, useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import type { HomeAPI } from '../../../shared/home/api';
import { connectorContextChanged } from '../../../shared/home/connectors';
import { workspacePath } from '../../../shared/files/being';
import { HomeFileAction } from '../../shared/components/being-files';
import { HomeLibrary } from '../models/home-library';
import { homeRecentFiles } from '../../shared/models/home-recent-files';
import { HomeFilePanel } from './home-file-panel';

const noChatFrame = { current: null };
export function HomeFileViewer({
  api,
  frame = noChatFrame,
  scope,
  children,
  onNotice,
}: {
  api?: HomeAPI;
  frame?: RefObject<HTMLIFrameElement | null>;
  scope: string;
  children: ReactNode;
  onNotice?: (message: string) => void;
}) {
  const [identityRevision, setIdentityRevision] = useState(0);
  const store = useMemo(
    () =>
      new HomeLibrary(
        api?.files || {
          list: async () => {
            throw new Error(t('updateTheAppToAccessHome'));
          },
          preview: async () => {
            throw new Error(t('updateTheAppToAccessHome'));
          },
          download: async () => {
            throw new Error(t('updateTheAppToAccessHome'));
          },
        },
      ),
    [api],
  );
  const previews = useMemo(
    () =>
      api?.files
        ? {
            ...deliveryPreview({
              preview: (path) => api.files!.preview(path, true),
              checkFileAccess: api.checkFileAccess,
              onInvalidate: () => {
                if (store.preview) store.closePreview();
              },
            }),
            OfficeCover,
            scope,
            identityKey: String(identityRevision),
            showDirectory: (path: string) => store.showDirectory(path),
          }
        : undefined,
    [api, scope, identityRevision, store],
  );
  const resources = useMemo(
    () => (api?.connectorResources ? homeConnectorResources(api.connectorResources) : undefined),
    [api?.connectorResources],
  );
  const { confirm, cancel, dialog } = useConfirmation();
  const [openerPort, setOpenerPort] = useState<MessagePort>();
  const open = useCallback(
    (
      path: string,
      action: 'preview' | 'download' | 'reveal' = 'preview',
      version?: DeliveryVersion,
      port?: MessagePort,
    ) => {
      if (action === 'download' || action === 'reveal') {
        if (store.busy) return;
        void store.download(path, action === 'reveal', version?.sha256).then(() => {
          const message = store.error || store.notice;
          if (message) onNotice?.(message);
        });
        return;
      }
      setOpenerPort(port);
      void store.open({
        path,
        name: path.split('/').pop()!,
        type: 'file',
        size: 0,
        sha256: version?.sha256,
        read: version && previews ? (signal) => previews.open(path, version, signal) : undefined,
      });
    },
    [store, onNotice, previews],
  );
  useEffect(() => {
    store.reset();
    let identity: string | undefined,
      canReadFiles: boolean | undefined,
      disposed = false,
      received = false;
    const receive = (state: Awaited<ReturnType<HomeAPI['state']>>) => {
      if (disposed) return;
      homeRecentFiles.setIdentity(state);
      const next = JSON.stringify([
        state.contextVersion,
        state.sessionVersion,
        state.accountId,
        state.chatBeingId,
        state.fileProfileId,
        state.lifecycle?.filesystem,
        state.authenticated,
        state.authenticating,
        state.username,
        state.binding,
      ]);
      if (identity === next && canReadFiles === state.canReadFiles) return;
      // A retry can itself restore access. Keep that request when the owner is unchanged.
      const restored = identity === next && canReadFiles === false && state.canReadFiles === true;
      if (identity !== undefined && !restored) {
        cancel();
        store.reset();
      }
      identity = next;
      canReadFiles = state.canReadFiles;
      setIdentityRevision((n) => n + 1);
      window.dispatchEvent(new Event(connectorContextChanged));
      const target = frame.current;
      if (target?.src.startsWith('beings://chat/'))
        target.contentWindow?.postMessage(
          {
            type: connectorContextChanged,
            revision: new URL(target.src).searchParams.get('revision'),
          },
          'beings://chat',
        );
    };
    const stop = api?.subscribe((state) => {
      received = true;
      receive(state);
    });
    void api
      ?.state()
      .then((state) => {
        if (!received) receive(state);
      })
      .catch(() => {});
    return () => {
      disposed = true;
      cancel();
      stop?.();
      store.reset();
    };
  }, [api, store, scope, frame, cancel]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const target = frame.current,
        message = event.data;
      if (
        !target?.getAttribute('src') ||
        event.source !== target.contentWindow ||
        event.origin !== 'beings://chat' ||
        ![
          'beings:home-file-preview',
          'beings:home-file-download',
          'beings:connector-resource',
        ].includes(message?.type) ||
        message.revision !== new URL(target.src).searchParams.get('revision')
      )
        return;
      if (message.type === 'beings:connector-resource') {
        const port = event.ports[0];
        if (!port || !resources || !Array.isArray(message.args)) return;
        if (
          message.operation === 'request' &&
          (typeof message.args[1] !== 'string' ||
            !message.args[1].startsWith('/v1/me/connector-imports/'))
        ) {
          port.postMessage({ error: t('unsupportedWorkspaceResource') });
          port.close();
          return;
        }
        const work =
          message.operation === 'context'
            ? resources.context()
            : message.operation === 'confirm-delete'
              ? confirm(workspaceCopyDeletionPrompt())
              : message.operation === 'request'
                ? resources.request(
                    message.args[0],
                    message.args[1],
                    message.args[2],
                    message.args[3],
                  )
                : Promise.reject(new Error(t('unsupportedWorkspaceAction')));
        void work
          .then(
            (value) => {
              if (
                frame.current?.contentWindow !== event.source ||
                new URL(frame.current.src).searchParams.get('revision') !== message.revision
              )
                return;
              port.postMessage({ value });
            },
            (error) =>
              port.postMessage({
                error: error instanceof Error ? error.message : t('workspaceRequestFailed'),
              }),
          )
          .finally(() => port.close());
        return;
      }
      let path: string;
      try {
        path = workspacePath(message.path);
      } catch {
        return;
      }
      const { sha256 } = message;
      if (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(sha256)))
        return;
      open(
        path,
        message.type === 'beings:home-file-download'
          ? message.reveal === true
            ? 'reveal'
            : 'download'
          : 'preview',
        sha256 ? { sha256 } : undefined,
        event.ports[0],
      );
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [frame, open, resources, confirm]);
  return (
    <ConnectorResourceAction.Provider value={resources}>
      <HomeFileAction.Provider value={open}>
        <HomeFilePreview.Provider value={previews}>{children}</HomeFilePreview.Provider>
        {dialog}
        <HomeFilePanel store={store} openerPort={openerPort} />
      </HomeFileAction.Provider>
    </ConnectorResourceAction.Provider>
  );
}
