import { expect, it } from 'vitest';
import type { LlmConfig } from '../../desktop/shared/llm';
import { readLlmResponse } from '../../desktop/renderer/shared/services/being-model';
import { modelHistory } from '../../desktop/renderer/chat/models/model-history';

const routes = [{ id: 'openai', base_url: 'https://official.test/v1' }];
const writing = { provider: 'openai', model: 'shared', base_url: 'https://custom.test/write/v1' };
const translation = { ...writing, base_url: 'https://custom.test/translate/v1' };

it('preserves both endpoints from the Heart response without requiring a catalog match', async () => {
  const history = [translation, writing];
  const config = await readLlmResponse<LlmConfig>(Response.json({ history }));
  expect(config.history).toEqual(history);
  const options = modelHistory(config.history, routes);
  expect([...options.custom.values()]).toEqual(history);
  expect(options.catalog).toEqual([]);
});

it('keeps catalog recents separate and deduplicates only equivalent custom choices', () => {
  const legacy = { provider: 'openai', model: 'legacy' };
  const official = { ...writing, base_url: routes[0].base_url + '/' };
  const responses = { ...writing, provider: 'openai-responses' };
  const google = { ...translation, provider: 'google' };
  const options = modelHistory(
    [
      legacy,
      official,
      writing,
      translation,
      responses,
      google,
      { ...writing, base_url: writing.base_url + '/' },
    ],
    routes,
  );
  expect(options.catalog).toEqual([legacy, { provider: 'openai', model: 'shared' }]);
  expect([...options.custom.values()]).toEqual([writing, translation, responses, google]);
});

it('isolates malformed history and projects only the fields needed by the custom form', async () => {
  const history = [
    null,
    {},
    { ...writing, model: ' ' },
    { ...writing, base_url: 77 },
    { ...writing, base_url: 'file:///invalid' },
    { ...writing, base_url: 'https://user:pass@invalid.test' },
    { ...writing, base_url: 'https://invalid.test/v1?api_key=hidden' },
    { ...translation, api_key: 'not-for-display', has_key: true },
  ];
  const config = await readLlmResponse<LlmConfig>(Response.json({ history }));
  expect([...modelHistory(config.history, []).custom.values()]).toEqual([translation]);
  const malformed = await readLlmResponse<LlmConfig>(Response.json({ history: {} }));
  expect(modelHistory(malformed.history, routes)).toEqual({ catalog: [], custom: new Map() });
});
