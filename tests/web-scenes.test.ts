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

it('preserves legacy Web IDs and enforces scope and the 500-scene limit without rewriting storage', () => {
  const local = storage();
  const key = 'town-web:scenes:alice';
  const scenes = Array.from({ length: 500 }, (_, index) => ({
    scene_id: `旧对话-${index}`, scene_meta: { client: 'town-web', scene_label: '讨论' },
  }));
  const active = scenes[0].scene_id;
  const group = { active, scope: 'current', scenes };
  local.setItem(key, JSON.stringify(group));
  expect(loadScenes('alice', local)).toEqual(group);
  for (const invalid of [
    { ...group, scenes: [...scenes, { ...scenes[0], scene_id: 'extra' }] },
    { ...group, scope: 'other' },
    { ...group, scenes: [scenes[0], { ...scenes[0], scene_id: 'bad id' }] },
    { ...group, scenes: [scenes[0], scenes[0]] },
    { ...group, scenes: [{ scene_id: active, scene_meta: { scene_label: 'x'.repeat(129) } }] },
    { ...group, scenes: [] },
  ]) {
    const raw = JSON.stringify(invalid);
    local.setItem(key, raw);
    expect(() => loadScenes('alice', local)).toThrow('无法读取此 Being 的对话目录，请检查浏览器存储后重试。');
    expect(local.getItem(key)).toBe(raw);
  }
});

it('opens main on upgrade without replacing a saved conversation or its label', () => {
  const local = storage();
  const main = loadScenes('alice', local).scenes[0];
  const older = { ...main, scene_id: 'bound-room', scene_meta: { client: 'desktop', scene_label: '旧对话' } };
  const raw = JSON.stringify({ active: older.scene_id, scope: 'all', scenes: [main, older] });
  local.setItem('town-web:scenes:alice', raw);
  expect(loadScenes('alice', local)).toEqual({ active: main.scene_id, scope: 'current', scenes: [main, older], generatedMainTitle: main.scene_meta.scene_label });
  expect(local.getItem('town-web:scenes:alice')).toBe(raw);
  local.setItem('town-web:scenes:alice', 'corrupt');
  expect(() => loadScenes('alice', local)).toThrow();
  expect(local.getItem('town-web:scenes:alice')).toBe('corrupt');
});

it('localizes a generated main title without rewriting storage or a custom label', () => {
  const local = storage();
  const key = 'town-web:scenes:alice';
  const main = loadScenes('alice', local);
  for (const title of ['Main chat', 'Travel plans']) {
    main.scenes[0].scene_meta.scene_label = title;
    const raw = JSON.stringify(main);
    local.setItem(key, raw);
    expect(loadScenes('alice', local).scenes[0].scene_meta.scene_label).toBe(title === 'Main chat' ? '主对话' : title);
    expect(local.getItem(key)).toBe(raw);
  }
});
