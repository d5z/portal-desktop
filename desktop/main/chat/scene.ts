import { t } from '../locales/chat';
import { t as sharedText } from '../../shared/locales/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isSceneGroup, type SceneGroup, type ChatScene } from '../../shared/chat/scenes';

// A room belongs to this persistent desktop profile, independently of the
// current Being, conversation session, page, Portal name or application version.
export async function loadDesktopScene(directory: string, version: string): Promise<ChatScene> {
  const file = path.join(directory, 'chat-scene.json');
  let sceneId: string;
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (
      typeof saved?.scene_id !== 'string' ||
      !/^desktop-[a-zA-Z0-9_-]{1,72}$/.test(saved.scene_id)
    ) {
      throw new Error(t('invalidDesktopConversationId'));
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
    scene_meta: {
      client: `portal-desktop/${version}`,
      get scene_label() {
        return sharedText('mainChat');
      },
    },
  };
}

const validSceneId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\x21-\x7e]{1,256}$/.test(value);

function sceneLabel(value: unknown): string {
  const label = typeof value === 'string' ? value.trim() : '';
  if (!label || label.length > 128 || /[\u0000-\u001f]/.test(label)) {
    throw new Error(t('invalidConversationName'));
  }
  return label;
}

/** Per-Being scene directory. Browsing never rewrites it. */
export class ChatSessions {
  private versions = new WeakMap<ChatScene, string>();
  private groups: Record<string, SceneGroup> = {};
  constructor(
    private directory: string,
    private fallback: ChatScene,
    private hasPending: (scope: string, id: string) => Promise<boolean>,
    private scopeFor: (endpoint: string) => string,
  ) {}
  async load() {
    try {
      const saved = JSON.parse(
        await readFile(path.join(this.directory, 'chat-sessions.json'), 'utf8'),
      );
      if (
        saved.version !== 1 ||
        !saved.groups ||
        typeof saved.groups !== 'object' ||
        Array.isArray(saved.groups)
      )
        throw new Error(t('invalidConversationDirectory'));
      for (const group of Object.values(saved.groups)) {
        if (!isSceneGroup(group, validSceneId)) throw new Error(t('invalidConversationDirectory'));
        group.active = group.scenes[0].scene_id;
      }
      this.groups = saved.groups;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  // Only a verified owner can select a persisted directory. Legacy address keys stay untouched.
  private group(endpoint: string) {
    return this.groups[this.scopeFor(endpoint)];
  }
  list(endpoint?: string): ChatScene[] {
    const scenes = (endpoint && this.group(endpoint)?.scenes) || [this.fallback];
    const { client, scene_label: mainLabel } = this.fallback.scene_meta;
    return scenes.map((scene, index) => ({
      ...scene,
      scene_meta: {
        ...scene.scene_meta,
        client,
        scene_label: index === 0 ? mainLabel : scene.scene_meta.scene_label,
      },
    }));
  }
  current(endpoint?: string): ChatScene {
    const scenes = this.list(endpoint);
    return (
      scenes.find((scene) => scene.scene_id === (endpoint && this.group(endpoint)?.active)) ||
      scenes[0]
    );
  }
  select(endpoint: string, id: string) {
    const scene = this.list(endpoint).find((scene) => scene.scene_id === id);
    if (!scene) throw new Error(t('conversationNotFoundOnThisDevice'));
    const group = this.group(endpoint);
    if (group) group.active = id;
    return scene;
  }
  async create(endpoint: string, name: unknown, activate = true, signal?: AbortSignal) {
    const scene: ChatScene = {
      scene_id: `desktop-${randomUUID()}`,
      scene_meta: { client: this.fallback.scene_meta.client, scene_label: sceneLabel(name) },
    };
    const scenes = this.list(endpoint);
    await this.save(
      endpoint,
      {
        active: activate ? scene.scene_id : (this.group(endpoint)?.active ?? scenes[0].scene_id),
        scenes: [...scenes, scene],
      },
      signal,
    );
    return scene;
  }
  async rename(endpoint: string, id: string, name: string, signal?: AbortSignal) {
    const group = this.group(endpoint);
    if (id === (group?.scenes[0] ?? this.fallback).scene_id)
      throw new Error(t('cannotRenameTheMainConversation'));
    const scene = group?.scenes.find((scene) => scene.scene_id === id);
    if (!group || !scene) throw new Error(t('conversationNotFoundOnThisDevice'));
    const renamed = {
      ...scene,
      scene_meta: { ...scene.scene_meta, scene_label: sceneLabel(name) },
    };
    await this.save(
      endpoint,
      {
        active: group.active,
        scenes: group.scenes.map((scene) => (scene.scene_id === id ? renamed : scene)),
      },
      signal,
    );
    return renamed;
  }
  removalVersion(endpoint: string, id: string, connectionRevision: string) {
    const group = this.group(endpoint);
    const scene = group?.scenes.find((row) => row.scene_id === id);
    if (!scene || scene === group.scenes[0]) return;
    let version = this.versions.get(scene);
    if (!version) {
      version = randomUUID();
      this.versions.set(scene, version);
    }
    return JSON.stringify([connectionRevision, version, group.active === id]);
  }
  async checkPending(endpoint: string, id: string) {
    const scope = this.scopeFor(endpoint);
    if (await this.hasPending(scope, id)) throw new Error(sharedText('scenePendingSends'));
    if (this.scopeFor(endpoint) !== scope) throw new Error(t('conversationChanged'));
  }
  async remove(endpoint: string, id: string, signal?: AbortSignal) {
    const group = this.group(endpoint);
    const main = group?.scenes[0] ?? this.fallback;
    if (id === main.scene_id) throw new Error(t('cannotDeleteTheMainConversation'));
    if (!group || !group.scenes.some((scene) => scene.scene_id === id))
      throw new Error(t('conversationNotFoundOnThisDevice'));

    await this.checkPending(endpoint, id);
    if (this.group(endpoint) !== group) throw new Error(t('conversationChanged'));
    await this.save(
      endpoint,
      {
        active: group.active === id ? main.scene_id : group.active,
        scenes: group.scenes.filter((scene) => scene.scene_id !== id),
      },
      signal,
    );
  }
  private async save(endpoint: string, group: SceneGroup, signal?: AbortSignal) {
    const scope = this.scopeFor(endpoint);
    const groups = { ...this.groups, [scope]: group };
    const file = path.join(this.directory, 'chat-sessions.json');
    await writeFile(file + '.tmp', JSON.stringify({ version: 1, groups }), { mode: 0o600 });
    signal?.throwIfAborted();
    if (this.scopeFor(endpoint) !== scope) throw new Error(t('conversationChanged'));
    await rename(file + '.tmp', file);
    this.groups = groups;
  }
}
