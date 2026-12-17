import { localized, listSeparator } from '../../shared/i18n';
import { t } from '../locales/chat';
import type { ChatScene } from '../../shared/chat/scenes';
import type { Exclusive } from '../app/mutations';
import type { ClientCommandRequest } from './client-server';
import type { ChatSessions } from './scene';

const actions = localized(
  () =>
    ({
      list: { fields: [], description: t('listConversationsDescription') },
      context: { fields: ['id'], description: t('sceneContextDescription') },
      get: { fields: ['scene_id'], description: t('lookupConversationDescription') },
      create: {
        fields: ['name'],
        optional: { activate: t('activateConversationDescription') },
        description: t('createConversationHelp'),
      },
      select: { fields: ['scene_id'], description: t('switchTheClientToTheSpecified') },
      update: {
        fields: ['scene_id', 'name'],
        description: t('renameAConversationWhilePreservingIts'),
      },
      delete: { fields: ['scene_id'], description: t('removeAConversationFromThisDevices') },
    }) as const,
);

export function createSceneCommand(
  sessions: ChatSessions | undefined,
  exclusive: Exclusive,
  currentEndpoint: () => string | undefined,
  changed: (endpoint: string, open: boolean, activeChanged: boolean) => void,
  readContext: (endpoint: string, sceneId: string, id: string) => string,
) {
  return (request: ClientCommandRequest, signal: AbortSignal) =>
    exclusive(async () => {
      signal.throwIfAborted();
      const { endpoint, sceneId, args } = request;
      if (!sessions || endpoint !== currentEndpoint())
        throw new Error(t('connectToThisClientsBeingFirst'));
      const scenes = sessions.list(endpoint);
      const main = scenes[0].scene_id;
      if (!scenes.some((scene) => scene.scene_id === sceneId))
        throw new Error(t('sceneCommandHelp'));
      const match = /^cli(?:\s+([a-z]+|--help))?(?:\s+([a-z]+|--help))?(?:\s+([\s\S]+))?$/.exec(
        args.trim(),
      );
      if (!match) throw new Error(t('invalidConversationCommand'));
      const [, group, action, argument = ''] = match;
      const help = () =>
        JSON.stringify({
          capability: 'scene',
          actions: Object.entries(actions())
            .filter(([name]) => !action || action === '--help' || name === action)
            .map(([name, spec]) => ({ operation: `scene.${name}`, ...spec })),
          scope: t('sceneScope'),
        });
      if ((!group || group === '--help') && !action) return help();
      if (group !== 'scene' || (action && action !== '--help' && !Object.hasOwn(actions(), action)))
        throw new Error(t('unknownSceneAction'));
      if (((!action || action === '--help') && !argument) || argument === '--help') return help();
      if (!action || action === '--help') throw new Error(t('invalidConversationCommandArguments'));
      const operation = action as keyof ReturnType<typeof actions>;
      if (
        sceneId !== main &&
        (operation === 'create' || operation === 'update' || operation === 'delete')
      ) {
        throw new Error(t('mainConversationRequired'));
      }
      if (operation === 'context') {
        if (!sceneId || !argument) throw new Error(t('sceneContextUnavailable'));
        return readContext(endpoint, sceneId, argument);
      }
      const input: Record<string, unknown> = argument.startsWith('--input ')
        ? JSON.parse(argument.slice('--input '.length))
        : argument
          ? { scene_id: argument }
          : {};
      const fields: readonly string[] = actions()[operation].fields;
      if (
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        Object.keys(input).some(
          (field) =>
            !fields.includes(field) &&
            !(
              operation === 'create' &&
              field === 'activate' &&
              typeof input.activate === 'boolean'
            ),
        ) ||
        fields.some((field) => !Object.hasOwn(input, field) || typeof input[field] !== 'string')
      ) {
        throw new Error(
          t('sceneArguments', { value: fields.join(listSeparator) || t('noArguments'), operation }),
        );
      }
      const { scene_id: targetId, name } = input as { scene_id: string; name: string };
      const describe = (scene: ChatScene) => ({
        scene_id: scene.scene_id,
        name: scene.scene_meta.scene_label,
        is_main: scene.scene_id === main,
      });
      if (operation === 'list') return JSON.stringify({ scenes: scenes.map(describe) });
      if (operation === 'get') {
        const scene = scenes.find((scene) => scene.scene_id === targetId);
        if (!scene) throw new Error(t('conversationNotFoundOnThisDevice'));
        return JSON.stringify(describe(scene));
      }
      const previous = sessions.current(endpoint);
      const open = operation === 'select' || (operation === 'create' && input.activate === true);
      let result;
      if (operation === 'create') result = describe(await sessions.create(endpoint, name, open));
      else if (operation === 'select') result = describe(sessions.select(endpoint, targetId));
      else if (operation === 'update')
        result = describe(await sessions.rename(endpoint, targetId, name));
      else {
        await sessions.remove(endpoint, targetId);
        result = { scene_id: targetId, deleted: true };
      }
      const current = sessions.current(endpoint);
      changed(
        endpoint,
        open,
        current.scene_id !== previous.scene_id ||
          current.scene_meta.scene_label !== previous.scene_meta.scene_label,
      );
      return JSON.stringify(open ? { ...result, selected: true } : result);
    });
}
