import { t } from '../locales/common';
import type { ConnectorContext, ConnectorResources } from '../../../shared/home/connectors';

function hostRequest<T>(operation: string, args: unknown[], signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(t('requestCanceled')));
      return;
    }
    const channel = new MessageChannel();
    // The shell owns the decision until the user answers or the Home session changes.
    const timer =
      operation === 'confirm-delete'
        ? undefined
        : setTimeout(() => finish(new Error(t('workspaceRequestTimedOutTryAgain'))), 65_000);
    const abort = () => finish(new Error(t('requestCanceled')));
    const finish = (error?: Error, value?: T) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      channel.port1.close();
      if (error) reject(error);
      else resolve(value as T);
    };
    signal?.addEventListener('abort', abort, { once: true });
    channel.port1.onmessage = (event) =>
      event.data.error ? finish(new Error(event.data.error)) : finish(undefined, event.data.value);
    window.parent.postMessage(
      {
        type: 'beings:connector-resource',
        operation,
        args,
        revision: new URLSearchParams(location.search).get('revision'),
      },
      '*',
      [channel.port2],
    );
  });
}
export const chatConnectorResources: ConnectorResources = {
  context: () => hostRequest<ConnectorContext>('context', []),
  confirmDelete: () => hostRequest<boolean>('confirm-delete', []),
  request: (context, path, method, body, signal) =>
    hostRequest('request', [context, path, method, body], signal),
};
