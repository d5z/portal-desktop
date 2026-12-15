import { afterEach, expect, it, vi } from 'vitest';
import { selfHostedCatalog } from '../../desktop/renderer/subagent/models/catalog';
import { modelDraft, modelPatch } from '../../desktop/renderer/subagent/models/model-profiles';

afterEach(() => vi.unstubAllGlobals());

it('uses only the gateway list and preserves distinct model IDs in upstream order', async () => {
  const request = vi.fn().mockResolvedValue(
    Response.json({
      object: 'list',
      data: [
        { id: 'family/Model-2', name: 'display' },
        null,
        { id: 42 },
        { id: ' ' },
        { id: 'invalid\u007f' },
        { id: '模'.repeat(257) },
        { id: 'glm5.3' },
        { id: 'family/Model-2' },
      ],
    }),
  );
  vi.stubGlobal('fetch', request);
  const signal = new AbortController().signal;
  const endpoint = 'https://being.test/one';
  expect(await selfHostedCatalog('one', endpoint, signal)).toEqual(['family/Model-2', 'glm5.3']);
  expect(request).toHaveBeenCalledExactlyOnceWith('beings://desktop/llm/one/v1/models', {
    credentials: 'omit',
    cache: 'no-store',
    signal,
    headers: new Headers({ 'X-Portal-Being-Endpoint': endpoint }),
  });
});

it('distinguishes an empty catalog from a rejected or malformed response', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ object: 'list', data: [] }))
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ models: [{ id: 'wrong' }] })),
  );
  const load = () =>
    selfHostedCatalog('one', 'https://being.test/one', new AbortController().signal);
  expect(await load()).toEqual([]);
  expect(await load()).toBeNull();
  expect(await load()).toBeNull();
});

it('keeps an existing gateway model usable offline without exposing its endpoint to a custom draft', () => {
  const draft = modelDraft({
    provider: 'portal-custom',
    model: 'offline',
    base_url: 'https://gateway.test/private',
    inherit_model: true,
    api_key_configured: true,
    thinking: 'medium',
    default_thinking: 'high',
  });
  expect(modelPatch(draft)).toEqual({
    subagentInherit: true,
    subagentSelfHostedModel: 'offline',
    subagentDefaultThinking: 'high',
  });
  expect(modelPatch({ ...draft, inherit: false }).subagentSetup).toMatchObject({
    model: '',
    base_url: '',
    api_key: '',
  });
});
