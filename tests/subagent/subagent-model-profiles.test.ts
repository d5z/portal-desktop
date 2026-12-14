import { afterEach, expect, it, vi } from 'vitest';
import {
  selfHostedCatalog,
  selfHostedModelIds,
} from '../../desktop/renderer/subagent/models/catalog';
import { modelDraft, modelPatch } from '../../desktop/renderer/subagent/models/model-profiles';

afterEach(() => vi.unstubAllGlobals());

it.each([Response.json({ routes: [{ id: 'custom' }] }), new Response('', { status: 404 })])(
  'does not probe a self-hosted route when the Being does not advertise it',
  async (response) => {
    const request = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', request);
    const catalog = await selfHostedCatalog('https://being.test', new AbortController().signal);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('beings://chat/api/llm/routes');
    expect(selfHostedModelIds(undefined, catalog)).toEqual(['glm5.3flash']);
    const preset = {
      id: 'a-preset',
      label: 'Early access',
      provider: 'self-hosted',
      model: 'new-model',
      base_url: 'https://private.test/v1',
      has_key: true,
    };
    expect(selfHostedModelIds([preset, preset], catalog)).toEqual(['glm5.3flash', 'new-model']);
  },
);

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
