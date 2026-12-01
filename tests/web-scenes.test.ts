import { expect, it } from "vitest";
import { loadScenes } from "../web/scenes";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    values,
  };
}
it('keeps one stable main conversation per Being', () => {
  const local = storage();
  const main = loadScenes('alice', local);
  expect(main.scenes).toHaveLength(1);
  expect(main.scope).toBe('current');
  expect(loadScenes('alice', local)).toEqual(main);
  expect(loadScenes('bob', local).active).not.toBe(main.active);
});

it('opens main on upgrade without replacing a saved conversation or its label', () => {
  const local = storage();
  const main = loadScenes('alice', local).scenes[0];
  const older = { ...main, scene_id: 'bound-room', scene_meta: { client: 'desktop', scene_label: '旧对话' } };
  const raw = JSON.stringify({ active: older.scene_id, scope: 'all', scenes: [main, older] });
  local.setItem('town-web:scenes:alice', raw);
  expect(loadScenes('alice', local)).toEqual({ active: main.scene_id, scope: 'current', scenes: [main, older] });
  expect(local.getItem('town-web:scenes:alice')).toBe(raw);
  local.setItem('town-web:scenes:alice', 'corrupt');
  expect(() => loadScenes('alice', local)).toThrow();
  expect(local.getItem('town-web:scenes:alice')).toBe('corrupt');
});
