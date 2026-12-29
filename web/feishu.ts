import {
  personalPath,
  validPersonalChange,
  type PersonalView,
} from '../desktop/shared/home/feishu-cli';
import type { HomeConnectorTool } from '../desktop/shared/home/api';
import type {
  ConnectorResourceMethod,
  ConnectorResources,
  ConnectorContext,
} from '../desktop/shared/home/connectors';
import {
  feishuBotPath,
  feishuRegistrationId,
  parseFeishuBot,
  validFeishuRequest,
} from '../desktop/shared/home/feishu';
import type { BotToolAPI } from '../desktop/renderer/connectors/hooks/use-connector-tools';
import { toolKey } from '../desktop/renderer/connectors/models/catalog';
import type { WebConnection } from './connection';
import { PortalError, type PortalRequestOptions } from './portal';
import { appIdentity, appRequest } from './home';

const toolsPath = (id: string) =>
  '/v1/me/kit-installations/' + encodeURIComponent(id) + '/connector-tools';

export function createFeishuClient(
  connection: WebConnection,
  account: string,
  profile: string,
  session: number,
  lifetime: AbortSignal,
) {
  const context = { endpoint: connection.endpoint, account, session, canWriteFiles: false };
  // Home scopes the chat through /me. Bot commands echo the ID from the bot resource.
  let botBeingId: string | undefined;
  let botToolsPath: string | undefined;
  async function verify(signal: AbortSignal, options?: PortalRequestOptions) {
    signal.throwIfAborted();
    const me = await appIdentity(connection, signal, options);
    signal.throwIfAborted();
    if (me.user.id !== account || me.being?.id !== profile)
      throw new PortalError(409, 'home_session_changed');
  }

  const resources: ConnectorResources = {
    context: async () => context,
    async request<T>(
      current: ConnectorContext,
      path: string,
      method: ConnectorResourceMethod = 'GET',
      body?: unknown,
      child?: AbortSignal,
    ) {
      const signal = child ? AbortSignal.any([lifetime, child]) : lifetime;
      signal.throwIfAborted();
      if (current !== context) throw new Error();
      if (path === personalPath) {
        const options = { promptOnReauth: false };
        if (method === 'PUT') {
          if (!validPersonalChange(body)) throw new Error();
          await verify(signal, options);
        } else if (method !== 'GET' || body !== undefined) throw new Error();
        const result = await appRequest<PersonalView>(
          connection,
          path,
          signal,
          method,
          body,
          options,
        );
        await verify(signal, options);
        return result as T;
      }
      if (path !== feishuBotPath) {
        // Only the connected bot's installation may serve the batch preview and write.
        if (!botToolsPath) throw new Error();
        if (method === 'POST' && path === botToolsPath + '/enable-all') await verify(signal);
        else if (method !== 'GET' || path !== botToolsPath || body !== undefined) throw new Error();
        return appRequest<T>(connection, path, signal, method, body);
      }
      let options: PortalRequestOptions | undefined;
      if (method === 'PUT') {
        if (!validFeishuRequest(body)) throw new Error();
        if (body.expected_being_id !== botBeingId)
          throw Object.assign(new Error(), { code: 'feishu_bot_changed' });
        // Registration errors stay in the detail, including errors from the identity check.
        const { action } = body;
        if (action === 'begin' || feishuRegistrationId(action)) options = { promptOnReauth: false };
        await verify(signal, options);
      } else if (method !== 'GET' || body !== undefined) throw new Error();
      const bot = parseFeishuBot(await appRequest(connection, path, signal, method, body, options));
      if (!bot) throw new Error();
      if (method === 'GET') await verify(signal);
      signal.throwIfAborted();
      if (botBeingId !== undefined && bot.being_id !== botBeingId)
        throw Object.assign(new Error(), { code: 'feishu_bot_changed' });
      botBeingId ??= bot.being_id;
      botToolsPath = bot.tools?.installation_id ? toolsPath(bot.tools.installation_id) : undefined;
      return bot as T;
    },
  };
  const api: BotToolAPI = {
    tools: (id) => appRequest<HomeConnectorTool[]>(connection, toolsPath(id), lifetime),
    async setTool(id, input) {
      await verify(lifetime);
      const updated = await appRequest<HomeConnectorTool>(
        connection,
        toolsPath(id),
        lifetime,
        'PUT',
        input,
      );
      if (toolKey(updated) !== toolKey(input) || updated.enabled !== input.enabled)
        throw new Error();
      return updated;
    },
  };
  return { resources, api };
}
