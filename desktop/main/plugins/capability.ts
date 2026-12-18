import { defineCapability, type InvocationContext } from '../capabilities/runtime';
import type { PluginRegistry } from './registry';

const text = { type: 'string', minLength: 1, maxLength: 100 };
const revision = { type: 'integer', minimum: 0 };
const note = { type: 'string', minLength: 1, maxLength: 1000 };
const requestId = { ...text, pattern: '^[a-zA-Z0-9_.:-]+$' };
const fields = { type: 'object' };
const methods = {
  available: ['read', 'List enabled plugins with Agent access.', {}],
  describe: ['read', 'Read the plugin contract before writing records.', { plugin: text }],
  list: [
    'read',
    'Read records. Use nextOffset to continue.',
    { plugin: text, offset: { type: 'integer', minimum: 0 } },
  ],
  get: ['read', 'Look up a record.', { plugin: text, id: text }],
  create: [
    'write',
    'Create a record using the plugin contract. Reuse requestId only for an identical retry.',
    { plugin: text, requestId, data: fields },
  ],
  update: [
    'write',
    'Update a record at its observed revision.',
    { plugin: text, requestId, id: text, expectedRevision: revision, patch: fields, note },
  ],
  configure: [
    'write',
    'Update plugin preferences at the observed workspace revision.',
    {
      plugin: text,
      requestId,
      expectedRevision: revision,
      preferences: {
        type: 'object',
        properties: {
          guidance: { type: 'string', maxLength: 2000 },
          focusId: { ...text, nullable: true },
        },
        additionalProperties: false,
      },
      note,
    },
  ],
} as const;

export function pluginCapability(plugins: Pick<PluginRegistry, 'agentCommand'>) {
  return defineCapability({
    name: 'plugins',
    description: 'Use plugins.available, then plugins.describe for the selected plugin contract.',
    parseCommand(command) {
      if (!command.trim()) return { operation: 'plugins.available' };
      const { op, ...input } = JSON.parse(command);
      if (typeof op !== 'string' || !Object.hasOwn(methods, op))
        throw new Error('Unknown plugin operation');
      return { operation: 'plugins.' + op, input };
    },
    operations: Object.fromEntries(
      Object.entries(methods).map(([op, [effect, description, properties]]) => {
        const required = Object.keys(properties).filter((field) => field !== 'offset');
        return [
          'plugins.' + op,
          {
            effect,
            description,
            inputSchema: { type: 'object', properties, required, additionalProperties: false },
            example: Object.fromEntries(
              required.map((field) => [
                field,
                field === 'expectedRevision'
                  ? 1
                  : ['data', 'patch', 'preferences'].includes(field)
                    ? {}
                    : field === 'requestId'
                      ? 'request-1'
                      : '<' + field + '>',
              ]),
            ),
            execute: async (
              input: Record<string, unknown>,
              { endpoint, sceneId, signal }: InvocationContext,
            ) => {
              const response = await plugins.agentCommand(
                endpoint,
                op === 'available' ? undefined : { ...input, op },
                sceneId,
                signal,
              );
              if (op !== 'describe') return response;
              const description = JSON.parse(response);
              const operations = Object.fromEntries(
                Object.entries(methods)
                  .filter(
                    ([name, [effect]]) =>
                      name !== 'available' &&
                      name !== 'describe' &&
                      (effect === 'read' || description.writable),
                  )
                  .map(([name]) => [
                    name,
                    {
                      capability: 'plugins',
                      ...(name === 'list'
                        ? { operation: 'plugins.list', input: { plugin: description.plugin } }
                        : { operation: 'plugins.' + name + '.help' }),
                    },
                  ]),
              );
              return JSON.stringify({
                ...description,
                operations,
                usage:
                  'Pass an operations entry to portal_client. For writes use the plugin contract and observed revision.',
              });
            },
          },
        ];
      }),
    ),
  });
}
