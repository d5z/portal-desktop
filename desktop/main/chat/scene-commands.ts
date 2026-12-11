import type { ChatScene } from '../../shared/types';
import type { Exclusive } from '../app/mutations';
import type { ClientCommandRequest } from './client-server';
import type { ChatSessions } from './scene';

const actions = {
  list: { fields: [], description: '列出本机当前 Being 的对话。' },
  get: { fields: ['scene_id'], description: '按对话 ID 查看名称和是否为主对话。' },
  create: { fields: ['name'], optional: { activate: '设为 true 时创建并打开，默认 false。' }, description: '新建对话，可同时切换客户端视口。' },
  select: { fields: ['scene_id'], description: '将当前客户端对话视口切换到指定对话。' },
  update: { fields: ['scene_id', 'name'], description: '修改已有对话名称，保留对话 ID 和历史。' },
  delete: { fields: ['scene_id'], description: '从本机对话列表移除对话，保留历史消息。' },
} as const;

export function createSceneCommand(sessions: ChatSessions | undefined, exclusive: Exclusive,
  currentEndpoint: () => string | undefined, changed: (endpoint: string, open: boolean, activeChanged: boolean) => void) {
  return (request: ClientCommandRequest, signal: AbortSignal) => exclusive(async () => {
    signal.throwIfAborted();
    const { endpoint, sceneId, args } = request;
    if (!sessions || endpoint !== currentEndpoint()) throw new Error('请先连接到当前客户端的 Being。');
    const scenes = sessions.list(endpoint);
    const main = scenes[0].scene_id;
    if (!scenes.some(scene => scene.scene_id === sceneId)) throw new Error('请从当前客户端的对话使用 /scene。');
    const match = /^cli(?:\s+([a-z]+|--help))?(?:\s+([a-z]+|--help))?(?:\s+([\s\S]+))?$/.exec(args.trim());
    if (!match) throw new Error('无效的对话命令。');
    const [, group, action, argument = ''] = match;
    const help = () => JSON.stringify({
      capability: 'scene',
      actions: Object.entries(actions).filter(([name]) => !action || action === '--help' || name === action)
        .map(([name, spec]) => ({ operation: `scene.${name}`, ...spec })),
      scope: '当前客户端的对话可查询和切换。创建、改名和移除在主对话中操作。',
    });
    if ((!group || group === '--help') && !action) return help();
    if (group !== 'scene' || (action && action !== '--help' && !Object.hasOwn(actions, action))) throw new Error('未知对话操作。请用 portal_client 的 scene 能力查看用法。');
    if (((!action || action === '--help') && !argument) || argument === '--help') return help();
    if (!action || action === '--help') throw new Error('无效的对话命令参数。');
    const operation = action as keyof typeof actions;
    if (sceneId !== main && (operation === 'create' || operation === 'update' || operation === 'delete')) {
      throw new Error('请回到主对话后创建、改名或移除对话。');
    }
    const input: Record<string, unknown> = argument.startsWith('--input ') ? JSON.parse(argument.slice('--input '.length)) : argument ? { scene_id: argument } : {};
    const fields: readonly string[] = actions[operation].fields;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(field => !fields.includes(field) && !(operation === 'create' && field === 'activate' && typeof input.activate === 'boolean')) ||
        fields.some(field => !Object.hasOwn(input, field) || typeof input[field] !== 'string')) {
      throw new Error(`请使用 ${fields.join('、') || '无参数'} 调用 scene.${operation}。`);
    }
    const { scene_id: targetId, name } = input as { scene_id: string; name: string };
    const describe = (scene: ChatScene) => ({ scene_id: scene.scene_id, name: scene.scene_meta.scene_label, is_main: scene.scene_id === main });
    if (operation === 'list') return JSON.stringify({ scenes: scenes.map(describe) });
    if (operation === 'get') {
      const scene = scenes.find(scene => scene.scene_id === targetId);
      if (!scene) throw new Error('本机没有这条对话。');
      return JSON.stringify(describe(scene));
    }
    const previous = sessions.current(endpoint);
    const open = operation === 'select' || (operation === 'create' && input.activate === true);
    let result;
    if (operation === 'create') result = describe(await sessions.create(endpoint, name, open));
    else if (operation === 'select') result = describe(sessions.select(endpoint, targetId));
    else if (operation === 'update') result = describe(await sessions.rename(endpoint, targetId, name));
    else {
      await sessions.remove(endpoint, targetId);
      result = { scene_id: targetId, deleted: true };
    }
    const current = sessions.current(endpoint);
    changed(endpoint, open, current.scene_id !== previous.scene_id || current.scene_meta.scene_label !== previous.scene_meta.scene_label);
    return JSON.stringify(open ? { ...result, selected: true } : result);
  });
}
