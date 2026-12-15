import { expect, it } from 'vitest';
import { subagentHealth } from '../../desktop/main/portal/status';
import type { SubagentConfig, SceneTask } from '../../desktop/shared/subagent/tasks';
const config: SubagentConfig = { provider: 'openrouter', model: 'test', thinking: 'medium', inherit_model: true, api_key_configured: false };
it('shows missing credentials independently of the engine ready flag', () => {
  expect(subagentHealth(config, { endpoint: '', tasks: [], subagentReady: true }, 'connected')).toMatchObject({ health: 'warning', apiKeyConfigured: false, ready: true });
});
it('keeps a recent failure visible but clears it after a newer completed task', () => {
  const failed: SceneTask = { id: 'failure', sceneId: 'a', status: 'failed', createdAt: 1, endedAt: 2, error: '模型鉴权失败' };
  const done: SceneTask = { id: 'success', sceneId: 'b', status: 'done', createdAt: 3, endedAt: 4 };
  expect(subagentHealth(config, { endpoint: '', tasks: [failed] }, 'connected')).toMatchObject({ health: 'error', lastTask: failed });
  expect(subagentHealth({ ...config, api_key_configured: true }, { endpoint: '', tasks: [done, failed], subagentReady: true }, 'connected')).toMatchObject({ health: 'ok', lastTask: done });
});
it('shows offline and unavailable runtimes instead of assuming a saved key means ready', () => {
  expect(subagentHealth({ ...config, api_key_configured: true }, { endpoint: '', tasks: [] }, 'error')).toMatchObject({ health: 'error', ready: false });
});

it('does not attribute an old model failure to a newly verified configuration', () => {
  const old: SceneTask = { id: 'old', sceneId: 'a', status: 'failed', createdAt: 1, endedAt: 2 };
  const current = { ...config, api_key_configured: true, validated_at: 3 };
  expect(subagentHealth(current, { endpoint: '', tasks: [old], subagentReady: true }, 'connected')).toMatchObject({ health: 'ok' });
  expect(subagentHealth(current, { endpoint: '', tasks: [{ ...old, id: 'new', createdAt: 4, endedAt: 5 }], subagentReady: true }, 'connected')).toMatchObject({ health: 'error' });
});

it.each([undefined, { provider: 'self-hosted', model: config.model }])('ignores a late failure from a task started before model validation (%o)', modelSelection => {
  const profile = { ...config, api_key_configured: true, name: 'gateway', id: 'saved', selfHosted: true, isDefault: true };
  const current = { ...config, api_key_configured: true, validated_at: 200, profiles: [profile] };
  const previous: SceneTask = { id: 'previous', sceneId: 'a', status: 'failed', createdAt: 120, endedAt: 270, modelSelection };
  const recent: SceneTask = { id: 'current', sceneId: 'a', status: 'done', createdAt: 210, endedAt: 220, modelSelection };
  const snapshot = { endpoint: '', subagentReady: true, tasks: [recent, previous] };
  expect(subagentHealth(current, snapshot, 'connected')).toMatchObject({ health: 'ok', lastTask: recent });
});

it('keeps a different profile’s failure out of the default model health', () => {
  const profile = { ...config, api_key_configured: true, name: 'primary', id: 'primary', selfHosted: false, isDefault: true };
  const current = { ...config, api_key_configured: true, profiles: [profile] };
  const failed: SceneTask = { id: 'failed', sceneId: 'a', status: 'failed', createdAt: 4, modelSelection: { provider: 'other', model: config.model } };
  const snapshot = { endpoint: '', subagentReady: true, tasks: [failed] };
  expect(subagentHealth(current, snapshot, 'connected').health).toBe('ok');
  failed.modelSelection = { provider: profile.id, model: config.model };
  expect(subagentHealth(current, snapshot, 'connected').health).toBe('error');
});

it('tracks the default gateway model across current and saved selections only', () => {
  const profile = { ...config, api_key_configured: true, name: 'gateway', id: 'saved', selfHosted: true, isDefault: true };
  const current = { ...config, api_key_configured: true, profiles: [profile] };
  const failed: SceneTask = { id: 'failed', sceneId: 'a', status: 'failed', createdAt: 1,
    modelSelection: { provider: 'self-hosted', model: profile.model } };
  const snapshot = { endpoint: '', subagentReady: true, tasks: [failed] };
  expect(subagentHealth(current, snapshot, 'connected')).toMatchObject({ health: 'error', lastTask: failed });
  expect(subagentHealth({ ...current, profiles: [{ ...profile, selfHosted: false }] }, snapshot, 'connected')).not.toHaveProperty('lastTask');
  const done: SceneTask = { ...failed, id: 'done', status: 'done', createdAt: 2,
    modelSelection: { provider: profile.id, model: profile.model } };
  snapshot.tasks.push(done, { ...failed, id: 'other', createdAt: 3, modelSelection: { provider: 'self-hosted', model: 'other' } });
  expect(subagentHealth(current, snapshot, 'connected')).toMatchObject({ health: 'ok', lastTask: done });
  const recovered: SceneTask = { ...failed, id: 'recovered', status: 'done', createdAt: 4 };
  snapshot.tasks.push(recovered);
  expect(subagentHealth(current, snapshot, 'connected')).toMatchObject({ health: 'ok', lastTask: recovered });
});
