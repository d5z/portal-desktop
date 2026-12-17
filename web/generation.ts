import { generationSnapshot } from '../desktop/shared/files/generation';
import {
  GenerationQueryError,
  type GenerationQuery,
} from '../desktop/renderer/chat/services/image-generations';
import { currentConnection } from './home';
import type { WebConnection } from './connection';
import { t } from '../desktop/renderer/locales/chat-runtime';

export function browserGenerationQuery(connection: WebConnection) {
  // Match the desktop gateway policy. Custom Loom origins have no trusted image gateway.
  if (new URL(connection.endpoint).origin !== 'https://echo.beings.town') return null;
  return (endpoint: string, being: string): GenerationQuery =>
    async (path, signal) => {
      const match =
        /^\/api\/being-service\/v1\/generations\/(gen_[A-Za-z0-9_-]{1,124}|by-request\/[A-Za-z0-9_-]{1,128})$/.exec(
          path,
        );
      if (
        !match ||
        connection.endpoint !== endpoint ||
        being !== connection.name ||
        !currentConnection(connection)
      )
        throw new GenerationQueryError(t('invalidCredentialsReconnectToBeing'), 409);
      const gateway = 'https://beings.town';
      const response = await fetch(gateway + path, {
        signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: {
          Authorization: 'Bearer ' + connection.token,
          'X-Being-Id': connection.name,
          Accept: 'application/json',
        },
      });
      if (!response.ok)
        throw new GenerationQueryError(
          t('generationStatusUnavailableHttpStatus', { status: response.status }),
          response.status,
        );
      const snapshot = generationSnapshot(await response.json(), gateway);
      if (
        !currentConnection(connection) ||
        (match[1].startsWith('by-request/')
          ? snapshot.client_request_id !== match[1].slice(11)
          : snapshot.id !== match[1])
      )
        throw new GenerationQueryError(t('imageNotFound'), 409);
      return snapshot;
    };
}
