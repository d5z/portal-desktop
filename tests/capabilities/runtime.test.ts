import { expect, it, vi } from 'vitest';
import { ClientCapabilityRuntime, defineCapability, type InvocationContext } from '../../desktop/main/capabilities/runtime';

const context: InvocationContext = {
  caller: 'heart', endpoint: 'fixture', generation: 3, sceneId: 'source',
  signal: new AbortController().signal,
};
const constraints = { allowExec: false, supervised: true };
const call = { ...constraints, capability: 'bookmarks', operation: 'links.create' };
const schema = {
  type: 'object', properties: { title: { type: 'string' } },
  required: ['title'], additionalProperties: false,
};

it('adds a domain through registration alone and runs the example returned by help', async () => {
  const authorize = vi.fn(async () => {});
  const execute = vi.fn(async (input: Record<string, unknown>, scope: InvocationContext) =>
    JSON.stringify({ title: input.title, source: scope.sceneId }));
  const module = defineCapability({
    name: 'bookmarks', description: 'Saved links',
    operations: {
      'links.create': { description: 'Save', effect: 'write', inputSchema: schema, example: { title: 'A' }, execute },
    },
  });
  expect(() => new ClientCapabilityRuntime([module, module], authorize)).toThrow('duplicate');
  const runtime = new ClientCapabilityRuntime([module], authorize);
  const catalog = JSON.parse(await runtime.invoke(constraints, context));
  expect(catalog).toMatchObject({ capabilities: ['bookmarks'], tools: { bookmarks: 'portal_client' } });
  const actions = JSON.parse(await runtime.invoke({ ...constraints, capability: 'bookmarks' }, context)).actions;
  expect(actions).toEqual([{ operation: 'links.create', description: 'Save', effect: 'write', required: ['title'] }]);
  const [help] = JSON.parse(await runtime.invoke({ ...call, operation: 'links.create.help' }, context)).actions;
  expect(help.inputSchema).toEqual(schema);
  for (const input of [{ title: 1 }, { title: 'A', effect: 'read' }, { sceneId: 'fake' }]) {
    await expect(runtime.invoke({ ...call, input }, context)).rejects.toThrow('invalid_parameter');
  }
  expect(authorize).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  expect(JSON.parse(await runtime.invoke({ ...constraints, ...help.toolExample }, context))).toEqual({ title: 'A', source: 'source' });
  expect(authorize).toHaveBeenCalledWith(context, expect.objectContaining({ effect: 'write', ...call }));
  expect(execute).toHaveBeenCalledOnce();
  const task = { ...context, caller: 'subagent' as const };
  expect(JSON.parse(await runtime.invoke(constraints, task)).capabilities).toEqual([]);
  await expect(runtime.invoke({ ...call, input: { title: 'A' } }, task)).rejects.toThrow('unknown_capability');
  expect(execute).toHaveBeenCalledOnce();
});

it('does not retry uncertain mutations and aborts the precise invocation on timeout', async () => {
  const execute = vi.fn((_input: Record<string, unknown>, scope: InvocationContext) => {
    return new Promise<string>((resolve) => scope.signal.addEventListener('abort', () => resolve('late')));
  });
  const module = defineCapability({
    name: 'bookmarks', description: 'Saved links',
    operations: {
      'links.create': { description: 'Save', effect: 'write', inputSchema: schema, timeout: 5, execute },
    },
  });
  const runtime = new ClientCapabilityRuntime([module], async () => {});
  await expect(runtime.invoke({ ...call, input: { title: 'B' } }, context)).rejects.toThrow('"status":"unknown"');
  expect(execute).toHaveBeenCalledOnce();
  expect(execute.mock.calls[0][1].signal.aborted).toBe(true);
  expect(context.signal.aborted).toBe(false);
});

it('preserves the resource owner’s receipt without polling or dispatching again', async () => {
  const lookup = { capability: 'bookmarks', operation: 'links.status', input: { request_id: 'a' } };
  const status = vi.fn(async () => 'complete');
  const runtime = new ClientCapabilityRuntime([defineCapability({
    name: 'bookmarks', description: 'Saved links',
    operations: {
      'links.create': {
        description: 'Save', effect: 'write', inputSchema: schema,
        execute: async () => ({ status: 'accepted', request_id: 'a', suggested_call: lookup }),
      },
      'links.status': {
        description: 'Check', effect: 'read', execute: status,
        inputSchema: { type: 'object', properties: { request_id: { type: 'string' } }, required: ['request_id'], additionalProperties: false },
      },
    },
  })], async () => {});
  const receipt = JSON.parse(await runtime.invoke({ ...call, input: { title: 'A' } }, context));
  expect(receipt).toEqual({ status: 'accepted', request_id: 'a', suggested_call: lookup });
  expect(status).not.toHaveBeenCalled();
  expect(await runtime.invoke({ ...constraints, ...receipt.suggested_call }, context)).toBe('complete');
});

it.each(['approval', 'interactive'])('stops waiting during %s even if the pending handler ignores cancellation', async (phase) => {
  const controller = new AbortController();
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve });
  const execute = vi.fn(async () => {
    await blocked;
    return 'stale result';
  });
  const runtime = new ClientCapabilityRuntime([defineCapability({
    name: 'bookmarks', description: 'Saved links',
    operations: {
      'links.create': { description: 'Save', effect: 'write', inputSchema: schema, timeout: 'interactive', execute },
    },
  })], async () => {
    if (phase === 'approval') await blocked;
  });
  const pending = runtime.invoke({ ...call, input: { title: 'A' } }, { ...context, signal: controller.signal });
  await Promise.resolve();
  controller.abort(new Error('disconnected'));
  await expect(pending).rejects.toThrow('disconnected');
  finish();
  await Promise.resolve();
  await Promise.resolve();
  expect(execute).toHaveBeenCalledTimes(phase === 'approval' ? 0 : 1);
});
