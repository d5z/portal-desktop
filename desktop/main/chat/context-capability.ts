import { defineCapability } from '../capabilities/runtime';
import type { ClientCommandRequest } from '../../shared/capabilities/types';

export function contextCapability(read: (request: ClientCommandRequest) => Promise<string>) {
  return defineCapability({
    name: 'context',
    description:
      'Recent local messages and cached conversations. Use context.read or context.scenes.',
    operations: {
      'context.read': {
        effect: 'read',
        description: 'Read recent messages. Defaults to the calling scene.',
        inputSchema: {
          type: 'object',
          properties: { scene_id: { type: 'string', pattern: '^\\S+$', maxLength: 1024 } },
          additionalProperties: false,
        },
        idField: 'scene_id',
        execute: (input, { endpoint, sceneId }) =>
          read({ endpoint, sceneId, verb: 'context', args: String(input.scene_id ?? '') }),
      },
      'context.scenes': {
        effect: 'read',
        description: 'List cached conversations and message counts.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: (_input, { endpoint, sceneId }) =>
          read({ endpoint, sceneId, verb: 'scenes', args: '' }),
      },
    },
  });
}
