import type { HomeConnectorTool } from '../desktop/shared/home/api';
import type {
  ConnectorResourceMethod,
  ConnectorResources,
  ConnectorContext,
} from '../desktop/shared/home/connectors';
import { feishuBotPath, parseFeishuBot, validFeishuRequest } from '../desktop/shared/home/feishu';
import type { BotToolAPI } from '../desktop/renderer/connectors/hooks/use-connector-tools';
import { toolKey } from '../desktop/renderer/connectors/models/catalog';
import type { WebConnection } from './connection';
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
  async function verify(signal: AbortSignal) {
    signal.throwIfAborted();
    const me = await appIdentity(connection, signal);
    signal.throwIfAborted();
    if (me.user.id !== account || me.being?.id !== profile)
      throw Object.assign(new Error(), { code: 'home_session_changed' });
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
      if (current !== context || path !== feishuBotPath) throw new Error();
      if (method === 'PUT') {
        if (!validFeishuRequest(body)) throw new Error();
        if (body.expected_being_id !== botBeingId)
          throw Object.assign(new Error(), { code: 'feishu_bot_changed' });
        await verify(signal);
      } else if (method !== 'GET' || body !== undefined) throw new Error();
      const bot = parseFeishuBot(await appRequest(connection, path, signal, method, body));
      if (!bot) throw new Error();
      if (method === 'GET') await verify(signal);
      if (botBeingId !== undefined && bot.being_id !== botBeingId)
        throw Object.assign(new Error(), { code: 'feishu_bot_changed' });
      botBeingId ??= bot.being_id;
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
