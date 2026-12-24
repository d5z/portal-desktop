import { localized } from '../../shared/i18n';
import { t } from '../locales/chat';
import type { ChatScene } from '../../shared/chat/scenes';
import type { Exclusive } from '../app/mutations';
import { defineCapability, type InvocationContext } from '../capabilities/runtime';
import type { ApprovalPrompt } from './tool-approval';
import type { ChatSessions } from './scene';

const actions = localized(
  () =>
    ({
      list: { effect: 'read', fields: [], description: t('listConversationsDescription') },
      context: { effect: 'read', fields: ['id'], description: t('sceneContextDescription') },
      get: {
        effect: 'read',
        fields: ['scene_id'],
        description: t('lookupConversationDescription'),
      },
      create: {
        effect: 'write',
        fields: ['name'],
        optional: { activate: t('activateConversationDescription') },
        description: t('createConversationHelp'),
      },
      select: {
        effect: 'write',
        fields: ['scene_id'],
        description: t('switchTheClientToTheSpecified'),
      },
      update: {
        effect: 'write',
        fields: ['scene_id', 'name'],
        description: t('renameAConversationWhilePreservingIts'),
      },
      delete: {
        effect: 'destructive',
        fields: ['scene_id'],
        description: t('removeAConversationFromThisDevices'),
      },
    }) as const,
);

export function createSceneCapability(
  sessions: ChatSessions | undefined,
  exclusive: Exclusive,
  currentEndpoint: () => string | undefined,
  changed: (endpoint: string, open: boolean, activeChanged: boolean) => void,
  readContext: (endpoint: string, sceneId: string, id: string) => string,
  revision: () => string,
  confirm: (input: ApprovalPrompt) => Promise<boolean>,
) {
  const run = async (
    operation: keyof ReturnType<typeof actions>,
    input: Record<string, unknown>,
    { endpoint, sceneId, signal }: InvocationContext,
  ) => {
    const result = await exclusive(async () => {
      signal.throwIfAborted();

      if (!sessions || endpoint !== currentEndpoint())
        throw new Error(t('connectToThisClientsBeingFirst'));
      const scenes = sessions.list(endpoint);
      const main = scenes[0].scene_id;
      if (!scenes.some((scene) => scene.scene_id === sceneId))
        throw new Error(t('sceneCommandHelp'));
      if (
        sceneId !== main &&
        (operation === 'create' || operation === 'update' || operation === 'delete')
      ) {
        throw new Error(t('mainConversationRequired'));
      }
      if (operation === 'context') {
        if (!sceneId) throw new Error(t('sceneContextUnavailable'));
        return readContext(endpoint, sceneId, input.id as string);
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
        const version = sessions.removalVersion(endpoint, targetId, revision());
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
      if (operation === 'create')
        result = describe(await sessions.create(endpoint, name, open, signal));
      else if (operation === 'select') result = describe(sessions.select(endpoint, targetId));
      else if (operation === 'update')
        result = describe(await sessions.rename(endpoint, targetId, name, signal));
      else throw new Error(t('unknownSceneAction'));
      signal.throwIfAborted();
      if (endpoint !== currentEndpoint()) throw new Error(t('connectToThisClientsBeingFirst'));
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

  return defineCapability({
    name: 'scene',
    description: t('sceneScope') + ' Use scene.create.help for field details.',
    parseCommand(command) {
      const match = /^cli(?:\s+([a-z]+|--help))?(?:\s+([a-z]+|--help))?(?:\s+([\s\S]+))?$/.exec(
        command.trim(),
      );
      if (!match) throw new Error(t('invalidConversationCommand'));
      const [, group, action, argument = ''] = match;
      if (group && group !== 'scene' && group !== '--help')
        throw new Error(t('unknownSceneAction'));
      if (!action || action === '--help') return {};
      const operation = 'scene.' + action;
      if (argument === '--help') return { operation: operation + '.help' };
      if (argument.startsWith('--input '))
        return { operation, input: JSON.parse(argument.slice(8)) };
      return { operation, id: argument || undefined };
    },
    operations: Object.fromEntries(
      Object.entries(actions()).map(([key, action]) => {
        const name = key as keyof ReturnType<typeof actions>;
        const properties: Record<string, object> = Object.fromEntries(
          action.fields.map((field) => [field, { type: 'string', minLength: 1 }]),
        );
        if ('optional' in action)
          properties.activate = { type: 'boolean', description: action.optional.activate };
        return [
          'scene.' + name,
          {
            effect: action.effect,
            ...(name === 'delete'
              ? { businessConfirmation: 'domain' as const, timeout: 'interactive' as const }
              : {}),
            description: action.description,
            inputSchema: {
              type: 'object',
              properties,
              required: action.fields,
              additionalProperties: false,
            },
            idField:
              action.fields.length === 1 && action.fields[0] !== 'name'
                ? action.fields[0]
                : undefined,
            example: Object.fromEntries(action.fields.map((field) => [field, '<' + field + '>'])),
            execute: (input: Record<string, unknown>, context: InvocationContext) =>
              run(name, input, context),
          },
        ];
      }),
    ),
  });
}
