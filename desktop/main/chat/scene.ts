import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChatScene } from '../../shared/types';

// A room belongs to this persistent desktop profile, independently of the
// current Being, conversation session, page, Portal name or application version.
export async function loadDesktopScene(directory: string, version: string): Promise<ChatScene> {
  const file = path.join(directory, 'chat-scene.json');
  let sceneId: string;
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (typeof saved?.scene_id !== 'string' || !/^desktop-[a-zA-Z0-9_-]{1,72}$/.test(saved.scene_id)) {
      throw new Error('无效的桌面对话标识。');
    }
    sceneId = saved.scene_id;
  } catch (error) {
    // Do not silently replace an unreadable room with a different identity.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    sceneId = `desktop-${randomUUID()}`;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(file + '.tmp', JSON.stringify({ scene_id: sceneId }), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  return {
    scene_id: sceneId,
    scene_meta: { client: `portal-desktop/${version}`, scene_label: '主对话' },
  };
}

const validSceneId = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,256}$/.test(value);

function sceneLabel(value: unknown): string {
  const label = typeof value === 'string' ? value.trim() : '';
  if (!label || label.length > 128 || /[\u0000-\u001f]/.test(label)) {
    throw new Error('对话名称需为 1–128 个字符，且不能换行。');
  }
  return label;
}

interface SessionGroup { active: string; scenes: ChatScene[] }

/** Per-Being scene directory. Browsing never rewrites it. */
export class ChatSessions {
  private groups: Record<string, SessionGroup> = {};
  constructor(private directory: string, private fallback: ChatScene) {}
  async load() {
    try {
      const saved = JSON.parse(await readFile(path.join(this.directory, 'chat-sessions.json'), 'utf8'));
      if (saved.version !== 1 || !saved.groups || typeof saved.groups !== 'object' || Array.isArray(saved.groups)) throw new Error('对话目录无效');
      for (const group of Object.values(saved.groups) as SessionGroup[]) {
        if (!group || !Array.isArray(group.scenes) || !group.scenes.length || group.scenes.some(scene =>
          !validSceneId(scene?.scene_id) ||
          typeof scene.scene_meta?.scene_label !== 'string' || !scene.scene_meta.scene_label.trim() || scene.scene_meta.scene_label.length > 128) ||
          new Set(group.scenes.map(scene => scene.scene_id)).size !== group.scenes.length || !group.scenes.some(scene => scene.scene_id === group.active)) throw new Error('对话目录无效');
        group.active = group.scenes[0].scene_id;
      }
      this.groups = saved.groups;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  list(endpoint?: string): ChatScene[] {
    const scenes = (endpoint && this.groups[endpoint]?.scenes) || [this.fallback];
    const { client, scene_label: mainLabel } = this.fallback.scene_meta;
    return scenes.map((scene, index) => ({
      ...scene,
      scene_meta: { ...scene.scene_meta, client, scene_label: index === 0 ? mainLabel : scene.scene_meta.scene_label },
    }));
  }
  current(endpoint?: string): ChatScene {
    const scenes = this.list(endpoint);
    return scenes.find(scene => scene.scene_id === (endpoint && this.groups[endpoint]?.active)) || scenes[0];
  }
  select(endpoint: string, id: string) {
    const scene = this.list(endpoint).find(scene => scene.scene_id === id);
    if (!scene) throw new Error('本机没有这条对话。');
    const group = this.groups[endpoint];
    if (group) group.active = id;
    return scene;
  }
  async create(endpoint: string, name: unknown, activate = true) {
    const scene: ChatScene = {
      scene_id: `desktop-${randomUUID()}`,
      scene_meta: { client: this.fallback.scene_meta.client, scene_label: sceneLabel(name) },
    };
    const scenes = this.list(endpoint);
    await this.save(endpoint, {
      active: activate ? scene.scene_id : this.groups[endpoint]?.active ?? scenes[0].scene_id,
      scenes: [...scenes, scene],
    });
    return scene;
  }
  async rename(endpoint: string, id: string, name: string) {
    const group = this.groups[endpoint];
    if (id === (group?.scenes[0] ?? this.fallback).scene_id) throw new Error('主对话不能改名。');
    const scene = group?.scenes.find(scene => scene.scene_id === id);
    if (!group || !scene) throw new Error('本机没有这条对话。');
    const renamed = { ...scene, scene_meta: { ...scene.scene_meta, scene_label: sceneLabel(name) } };
    await this.save(endpoint, { active: group.active, scenes: group.scenes.map(scene => scene.scene_id === id ? renamed : scene) });
    return renamed;
  }
  async remove(endpoint: string, id: string) {
    const group = this.groups[endpoint];
    const main = group?.scenes[0] ?? this.fallback;
    if (id === main.scene_id) throw new Error('主对话不能删除。');
    if (!group || !group.scenes.some(scene => scene.scene_id === id)) throw new Error('本机没有这条对话。');

    await this.save(endpoint, {
      active: group.active === id ? main.scene_id : group.active,
      scenes: group.scenes.filter(scene => scene.scene_id !== id),
    });
  }
  private async save(endpoint: string, group: SessionGroup) {
    const groups = { ...this.groups, [endpoint]: group };
    const file = path.join(this.directory, 'chat-sessions.json');
    await writeFile(file + '.tmp', JSON.stringify({ version: 1, groups }), { mode: 0o600 });
    await rename(file + '.tmp', file);
    this.groups = groups;
  }
}
