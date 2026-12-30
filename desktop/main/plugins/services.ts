import { TOWN_ENABLED } from '../../shared/environment';
import { navigationViews } from './workspace';
import { t } from '../locales/plugins';
import { historyText } from '../../shared/chat/content';
import type {
  PluginBeingContext,
  PluginCapability,
  PluginManifest,
} from '../../shared/plugins/manifest';
import { townRoute } from '../../shared/town/client';
import type { TownQuery, TownResult } from '../../shared/town/types';
import type { SceneTaskSnapshot } from '../../shared/subagent/tasks';
import type {
  PluginEventTopic,
  PluginTaskSnapshot,
  PluginWorkspaceContext,
} from '../../../plugins/sdk';
import { createHash } from 'node:crypto';
import type { ChatProxy } from '../chat/proxy';
import { pluginWorkOperations } from './work';

export interface PluginCallContext {
  manifest: PluginManifest;
  signal: AbortSignal;
  emit: (text: string) => void;
  check: () => void;
}
export interface PluginServices {
  contextKey(): string;
  endpoint?(): string;
  sceneId?(): string;
  call(method: string, value: unknown, context: PluginCallContext): Promise<unknown>;
}
export function eventCapability(topic: unknown): PluginCapability {
  const topics = {
    'workspace.changed': 'workspace.read',
    'town.changed': 'town.private.read',
    'tasks.changed': 'being.tasks.read',
    'agent.changed': 'agent.read',
    'work.changed': 'work.read',
  } as const;
  if (
    typeof topic !== 'string' ||
    !Object.hasOwn(topics, topic) ||
    (!TOWN_ENABLED && topic === 'town.changed')
  )
    throw new Error(t('topicUnavailable'));
  return topics[topic as PluginEventTopic];
}
export function capabilityFor(method: string, value?: unknown): PluginCapability {
  if (method === 'events.subscribe' || method === 'events.unsubscribe')
    return eventCapability((value as { topic?: unknown })?.topic);
  if (method === 'workspace.context') return 'workspace.read';
  if (method === 'agent.snapshot') return 'agent.read';
  if (method === 'agent.mutate') return 'agent.write';
  if (method === 'network.fetch') return 'network';
  if (method === 'being.tasks.list') return 'being.tasks.read';
  if (method === 'work.read') return 'work.read';
  if (method === 'work.focus') return 'work.view';
  if (Object.hasOwn(pluginWorkOperations, method)) return pluginWorkOperations[method].capability;
  if (
    method.startsWith('storage.') &&
    ['storage.load', 'storage.save', 'storage.patch'].includes(method)
  )
    return 'storage';
  if (TOWN_ENABLED && method === 'town.query') {
    const query = value as TownQuery;
    // Validate with a placeholder identity; the real client still owns authentication.
    return townRoute(query, 'plugin-reader').private ? 'town.private.read' : 'town.public.read';
  }
  const methods: Record<string, PluginCapability> = {
    'being.context': 'being.read',
    'being.history': 'being.read',
    'being.compose': 'being.compose',
    'being.chat': 'being.chat',
    'ui.notice': 'ui',
    'ui.navigate': 'ui',
    'ui.openExternal': 'external.open',
  };
  if (!Object.hasOwn(methods, method)) throw new Error(t('operationUnavailable'));
  return methods[method];
}
export function boundedText(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0'))
    throw new Error(t('invalidText'));
  return value;
}
async function readBounded(response: Response, limit = 1024 * 1024) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(t('beingHttpError', { status: response.status }));
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error(t('emptyResponse'));
  let bytes = 0,
    text = '';
  const decoder = new TextDecoder();
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      if ((bytes += item.value.length) > limit) throw new Error(t('responseLimit'));
      text += decoder.decode(item.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export function createPluginServices(options: {
  contextKey: () => string;
  being: () => PluginBeingContext;
  endpoint: () => string;
  town?: (query: TownQuery, signal: AbortSignal) => Promise<TownResult>;
  proxy: Pick<ChatProxy, 'handle'>;
  confirmChat: (
    name: string,
    being: PluginBeingContext,
    text: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  workspace?: (manifest: PluginManifest) => PluginWorkspaceContext;
  tasks?: () => Promise<SceneTaskSnapshot>;
  openExternal?: (url: string) => Promise<void>;
  fetcher?: typeof fetch;
}): PluginServices {
  let chatting = false;
  return {
    contextKey: options.contextKey,
    endpoint: options.endpoint,
    sceneId: () => options.being().sceneId,
    async call(method, value, context) {
      context.check();
      if (method === 'town.query') {
        if (!options.town) throw new Error(t('operationUnavailable'));
        return options.town(value as TownQuery, context.signal);
      }
      if (method === 'being.context') return options.being();
      if (method === 'workspace.context') {
        if (!options.workspace) throw new Error(t('workspaceUnavailable'));
        return options.workspace(context.manifest);
      }
      if (method === 'network.fetch') {
        const input = value as {
          url?: unknown;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
        };
        let url: URL;
        try {
          url = new URL(boundedText(input?.url, 8192));
        } catch {
          throw new Error(t('invalidApiUrl'));
        }
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error(t('apiProtocol'));
        if (!options.fetcher) throw new Error(t('networkUnavailable'));
        if (input.body !== undefined && typeof input.body !== 'string')
          throw new Error(t('invalidBody'));
        const signal = AbortSignal.any([context.signal, AbortSignal.timeout(25000)]);
        const response = await options.fetcher(url.href, {
          method: input.method || 'GET',
          headers: input.headers,
          body: input.body,
          signal,
          credentials: 'omit',
          redirect: 'follow',
        });
        const reader = response.body?.getReader();
        let body = '',
          bytes = 0;
        const decoder = new TextDecoder();
        try {
          if (reader)
            while (true) {
              const item = await reader.read();
              if (item.done) break;
              context.check();
              if ((bytes += item.value.byteLength) > 8 * 1024 * 1024)
                throw new Error(t('apiLimit'));
              body += decoder.decode(item.value, { stream: true });
            }
          body += decoder.decode();
        } finally {
          await reader?.cancel().catch(() => {});
        }
        context.check();
        return {
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers),
          body,
          url: response.url || url.href,
          redirected: response.redirected,
        };
      }
      if (method === 'ui.openExternal') {
        let url: URL;
        try {
          url = new URL(boundedText(value, 8192));
        } catch {
          throw new Error(t('invalidLink'));
        }
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
          throw new Error(t('linkProtocol'));
        if (!options.openExternal) throw new Error(t('linkServiceUnavailable'));
        context.check();
        await options.openExternal(url.href);
        return;
      }
      if (method === 'ui.notice')
        return { text: boundedText(value, 300), plugin: context.manifest.name };
      if (method === 'ui.navigate') {
        const target = value as { view?: string; id?: string };
        if (
          !target ||
          !navigationViews.includes(target.view || '') ||
          (target.id !== undefined &&
            (typeof target.id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(target.id)))
        )
          throw new Error(t('invalidClientPage'));
        return { view: target.view, id: target.id };
      }
      const being = options.being();
      if (!being.connected || !being.sceneId) throw new Error(t('chooseChat'));
      if (method === 'being.tasks.list') {
        if (!options.tasks) throw new Error(t('tasksUnavailable'));
        const endpoint = options.endpoint();
        const snapshot = await options.tasks();
        context.check();
        if (snapshot.endpoint !== endpoint) throw new Error(t('taskBeingChanged'));
        const result: PluginTaskSnapshot = {
          scopeId: createHash('sha256').update(endpoint).digest('hex'),
          sceneId: being.sceneId,
          ready: snapshot.subagentReady === true,
          configured: snapshot.subagentConfigured === true,
          enabled: snapshot.subagentEnabled === true,
          tasks: snapshot.tasks
            .filter((task) => task.sceneId === being.sceneId)
            .slice(-200)
            .flatMap((task) =>
              task.status === 'unknown'
                ? []
                : [
                    {
                      id: task.id,
                      status: task.status,
                      createdAt: task.createdAt,
                      ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }),
                    },
                  ],
            ),
        };
        return result;
      }
      if (method === 'being.compose')
        return {
          text: boundedText(value, 16000),
          sceneId: being.sceneId,
          plugin: context.manifest.name,
        };
      const headers = {
        'X-Portal-Being-Endpoint': options.endpoint(),
        'X-Portal-Scene-Id': being.sceneId,
      };
      if (method === 'being.history') {
        const limit = (value as { limit?: number } | undefined)?.limit ?? 30;
        if (!Number.isInteger(limit) || limit < 1 || limit > 100)
          throw new Error(t('historyLimit'));
        const response = await options.proxy.handle(
          new Request(`beings://chat/api/history?limit=100`, {
            headers,
            signal: AbortSignal.any([context.signal, AbortSignal.timeout(20000)]),
          }),
        );
        const data = JSON.parse(await readBounded(response));
        if (!Array.isArray(data.messages)) throw new Error(t('invalidHistory'));
        return {
          sceneId: being.sceneId,
          messages: data.messages
            .filter(
              (m: any) =>
                m &&
                m.scene_id === being.sceneId &&
                ['user', 'being', 'assistant'].includes(m.role) &&
                typeof m.content === 'string',
            )
            .slice(-limit)
            .map((m: any) => ({
              role: m.role,
              content: (m.role === 'user' ? historyText(m.content) : m.content).slice(0, 16000),
              ...(typeof m.at === 'string' ? { at: m.at } : {}),
            })),
        };
      }
      if (method !== 'being.chat') throw new Error(t('operationDisabled'));
      const message = boundedText(value, 16000);
      if (chatting) throw new Error(t('chatBusy'));
      chatting = true;
      try {
        const confirmationExpires = Date.now() + 5 * 60 * 1000;
        if (!(await options.confirmChat(context.manifest.name, being, message, context.signal)))
          throw new Error(t('sendCanceled'));
        if (Date.now() > confirmationExpires) throw new Error(t('confirmationExpired'));
        context.check();
        const response = await options.proxy.handle(
          new Request('beings://chat/api/chat/stream', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ message }),
            signal: AbortSignal.any([context.signal, AbortSignal.timeout(120000)]),
          }),
        );
        if (response.status === 202) {
          await response.body?.cancel();
          return { status: 'accepted', text: '', sceneId: being.sceneId };
        }
        if (
          !response.ok ||
          !response.body ||
          !response.headers.get('content-type')?.includes('text/event-stream')
        ) {
          await response.body?.cancel();
          throw new Error(t('chatStreamInvalid', { status: response.status }));
        }
        const reader = response.body!.getReader(),
          decoder = new TextDecoder();
        let buffer = '',
          text = '',
          bytes = 0,
          completed = false;
        const consume = (block: string) => {
          const lines = block.split('\n');
          const event = lines
            .find((line) => line.startsWith('event:'))
            ?.slice(6)
            .trim();
          const body = lines
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (!body || !['content_block_delta', 'message_stop', 'error'].includes(event || ''))
            return;
          const data = JSON.parse(body);
          if (typeof data.scene_id === 'string' && data.scene_id !== being.sceneId) return;
          if (event === 'error') throw new Error(t('chatError'));
          if (event === 'message_stop') completed = true;
          if (event === 'content_block_delta' && typeof data.delta?.text === 'string') {
            completed = false;
            text += data.delta.text;
            context.check();
            context.emit(data.delta.text);
          }
        };
        try {
          while (true) {
            const item = await reader.read();
            if (item.done) break;
            if ((bytes += item.value.length) > 1024 * 1024) throw new Error(t('chatLimit'));
            buffer += decoder.decode(item.value, { stream: true });
            buffer = buffer.replace(/\r\n/g, '\n');
            let end;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
              consume(buffer.slice(0, end));
              buffer = buffer.slice(end + 2);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) consume(buffer);
          if (!completed) throw new Error(t('chatInterrupted'));
          return { status: 'completed', text, sceneId: being.sceneId };
        } finally {
          await reader.cancel().catch(() => {});
        }
      } finally {
        chatting = false;
      }
    },
  };
}
