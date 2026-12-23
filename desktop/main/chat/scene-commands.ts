import { localized, listSeparator } from '../../shared/i18n';
import { t } from '../locales/chat';
import type { ChatScene } from '../../shared/chat/scenes';
import type { Exclusive } from '../app/mutations';
import type { ClientCommandRequest } from './client-server';
import type { ApprovalPrompt } from './tool-approval';
import type { ChatSessions } from './scene';

const actions = localized(
  () =>
    ({
      list: { fields: [], description: t('listConversationsDescription') },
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
  revision: () => string,
  confirm: (input: ApprovalPrompt) => Promise<boolean>,
) {
  return async (request: ClientCommandRequest, signal: AbortSignal) => {
    const subject = revision();
    const result = await exclusive(async () => {
      signal.throwIfAborted();
      const { endpoint, sceneId, args } = request;
      if (!sessions || endpoint !== currentEndpoint() || subject !== revision())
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
      if (operation === 'delete') {
        if (targetId === main) throw new Error(t('cannotDeleteTheMainConversation'));
        const scene = scenes.find((row) => row.scene_id === targetId);
        const version = sessions.removalVersion(endpoint, targetId, subject);
        if (!scene || !version) throw new Error(t('conversationNotFoundOnThisDevice'));
        await sessions.checkPending(endpoint, targetId);
        const active = sessions.current(endpoint).scene_id === targetId;
        // Wait for the decision outside the mutation queue.
        return async () => {
          signal.throwIfAborted();
          const allowed = await confirm({
            title: t('removeConversationTitle'),
            removal: { kind: 'scene' },
            message: t('removeConversationImpact'),
            detail: [
              t('conversationSource', { id: JSON.stringify(main) }),
              JSON.stringify(scene.scene_meta.scene_label),
              JSON.stringify(targetId),
              ...(active ? [t('returnToMain')] : []),
            ].join('\n'),
            signal,
          });
          if (!allowed) return JSON.stringify({ cancelled: true });
          return exclusive(async () => {
            signal.throwIfAborted();
            if (
              endpoint !== currentEndpoint() ||
              sessions.list(endpoint)[0].scene_id !== main ||
              sessions.removalVersion(endpoint, targetId, revision()) !== version
            )
              throw new Error(t('conversationChanged'));
            await sessions.remove(endpoint, targetId, signal);
            changed(endpoint, false, active);
            return JSON.stringify({ scene_id: targetId, deleted: true });
          });
        };
      }
      const previous = sessions.current(endpoint);
      const open = operation === 'select' || (operation === 'create' && input.activate === true);
      let result;
      if (operation === 'create') result = describe(await sessions.create(endpoint, name, open));
      else if (operation === 'select') result = describe(sessions.select(endpoint, targetId));
      else if (operation === 'update')
        result = describe(await sessions.rename(endpoint, targetId, name));
      else throw new Error(t('unknownSceneAction'));
      const current = sessions.current(endpoint);
      changed(
        endpoint,
        open,
        current.scene_id !== previous.scene_id ||
          current.scene_meta.scene_label !== previous.scene_meta.scene_label,
      );
      return JSON.stringify(open ? { ...result, selected: true } : result);
    });
    return typeof result === 'function' ? result() : result;
  };
}
