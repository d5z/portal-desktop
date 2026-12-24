import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initializeLocale, locale } from '../../desktop/shared/i18n';
import { ChatSessions, loadDesktopScene } from '../../desktop/main/chat/scene';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { parseConnection } from '../../desktop/main/chat/connection';

const directories: string[] = [];
async function profile() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-chat-scene-'));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    const target = path.resolve(directory);
    if (path.dirname(target) !== path.resolve(os.tmpdir()) || !path.basename(target).startsWith('portal-chat-scene-')) throw new Error('Unexpected test directory');
    await rm(target, { recursive: true, force: true });
  }
});

describe('persistent desktop room', () => {
  it('keeps its ID and main label across restart and upgrade, and separates profiles', async () => {
    const directory = await profile();
    const first = await loadDesktopScene(directory, '0.1.2');
    expect(first.scene_id).toMatch(/^desktop-[0-9a-f-]{36}$/);
    expect(first.scene_meta).toEqual({ client: 'portal-desktop/0.1.2', scene_label: '主对话' });
    expect(await loadDesktopScene(directory, '0.1.2')).toEqual(first);
    const upgraded = await loadDesktopScene(directory, '0.1.3');
    expect(upgraded.scene_id).toBe(first.scene_id);
    expect(upgraded.scene_meta).toEqual({ client: 'portal-desktop/0.1.3', scene_label: '主对话' });
    expect(JSON.parse(await readFile(path.join(directory, 'chat-scene.json'), 'utf8'))).toEqual({ scene_id: first.scene_id });
    const other = await loadDesktopScene(path.join(directory, 'other-profile'), '0.1.2');
    expect(other.scene_id).not.toBe(first.scene_id);
  });

  it.each(['{incomplete', '{"scene_id":""}'])('preserves an invalid saved identity instead of silently switching rooms: %s', async saved => {
    const directory = await profile(), file = path.join(directory, 'chat-scene.json');
    await writeFile(file, saved);
    await expect(loadDesktopScene(directory, '0.1.2')).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe(saved);
  });

  it('does not return a temporary identity if persistence fails', async () => {
    const directory = await profile();
    await mkdir(path.join(directory, 'chat-scene.json.tmp'));
    await expect(loadDesktopScene(directory, '0.1.2')).rejects.toThrow();
    await expect(readFile(path.join(directory, 'chat-scene.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('desktop scene request scope', () => {
  const connection = parseConnection('https://fixture.test/alice/?token=fixture');
  const scene = { scene_id: 'desktop-fixture', scene_meta: { client: 'portal-desktop/0.1.2', scene_label: '桌面·PC' } };

  it.each([scene, undefined])('leaves history, stop and config requests unchanged when the scene is %j', async configuredScene => {
    const upstream = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = new Request('https://fixture.test', init);
      return Response.json({ body: await request.text() });
    });
    for (const [route, method, body] of [
      ['/api/stop', 'POST', '{ "stream_id": "stream" }'],
      ['/api/llm/config', 'PATCH', '{ "sbs_enabled": "off" }'],
      ['/api/history', 'GET', undefined],
    ] as const) {
      const proxy = new ChatProxy(() => connection, upstream, configuredScene);
      const result = await proxy.handle(new Request('beings://chat' + route, { method, body }));
      expect(await result.json()).toEqual({ body: body || '' });
    }
  });

  it.each(['loom-Willow', 'all', 'desktop-other'])('overrides renderer scene %s with the persistent desktop identity', async rendererScene => {
    const upstream = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => Response.json(await new Request('https://fixture.test', init).json()));
    const proxy = new ChatProxy(() => connection, upstream, scene);
    const body = { message: '保持原文', session_id: 'session-fixture', attachments: [{ media_type: 'text/plain', data: 'YWJj' }] };
    const result = await proxy.handle(new Request('beings://chat/api/chat/stream', { method: 'POST', body: JSON.stringify({
      ...body, scene_id: rendererScene, scene_meta: { client: 'loom-web', scene_label: '网页' },
    }) }));
    expect(await result.json()).toEqual({ ...body, ...scene });
  });

  it.each([{}, { scene_id: 'loom-Willow', scene_meta: { client: 'loom-web', scene_label: '网页' } }])('blocks sending without a desktop identity even if the renderer supplies %j', async suppliedScene => {
    const upstream = vi.fn();
    const proxy = new ChatProxy(() => connection, upstream);
    const result = await proxy.handle(new Request('beings://chat/api/chat/stream', { method: 'POST', body: JSON.stringify({ message: '你好', ...suppliedScene }) }));
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({ error: '客户端对话不可用，暂时无法发送消息。请检查启动提示并重启客户端。' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(['{invalid', 'null', '[]', '"message"'])('rejects invalid chat JSON before sending: %s', async body => {
    const upstream = vi.fn();
    const proxy = new ChatProxy(() => connection, upstream, scene);
    const result = await proxy.handle(new Request('beings://chat/api/chat/stream', { method: 'POST', body }));
    expect(result.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('multiple sessions for one Being', () => {
  it('translates only the generated main title, including when a user title matches its old text', async () => {
    const previous = locale;
    const directory = await profile();
    try {
      initializeLocale('zh');
      const main = await loadDesktopScene(directory, 'test');
      const sessions = new ChatSessions(directory, main);
      const user = await sessions.create('alice', '主对话', false);
      const file = path.join(directory, 'chat-sessions.json');
      const original = await readFile(file, 'utf8');
      initializeLocale('en');
      expect(sessions.current('alice').scene_id).toBe(main.scene_id);
      expect(sessions.list('alice').map(scene => scene.scene_meta.scene_label)).toEqual(['Main chat', '主对话']);
      expect(sessions.select('alice', user.scene_id).scene_meta.scene_label).toBe('主对话');
      expect(await readFile(file, 'utf8')).toBe(original);
    } finally {
      initializeLocale(previous);
    }
  });
  it('does not publish or persist a cancelled scene edit and permits the next edit', async () => {
    const directory = await profile();
    const main = await loadDesktopScene(directory, 'test');
    const sessions = new ChatSessions(directory, main);
    const original = await sessions.create('alice', 'Original');
    const controller = new AbortController();
    const pending = sessions.rename('alice', original.scene_id, 'Stale', controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(sessions.current('alice')).toEqual(original);
    const restored = new ChatSessions(directory, main);
    await restored.load();
    expect(restored.list('alice')).toEqual([main, original]);
    await sessions.rename('alice', original.scene_id, 'Current');
    await restored.load();
    expect(restored.list('alice')[1].scene_meta.scene_label).toBe('Current');
  });
  it('keeps large desktop directories and rejects invalid edits without replacing the loaded scenes', async () => {
    const directory = await profile();
    const main = await loadDesktopScene(directory, 'test');
    const sessions = new ChatSessions(directory, main);
    const file = path.join(directory, 'chat-sessions.json');
    const scenes = Array.from({ length: 501 }, (_, index) => ({ ...main, scene_id: `legacy:${index}` }));
    const active = scenes[0].scene_id;
    const saved = (alice: unknown) => JSON.stringify({ version: 1, groups: { alice } });
    await writeFile(file, saved({ active, scenes }));
    await sessions.load();
    expect(sessions.list('alice')).toEqual(scenes);
    for (const group of [
      { active, scenes: [scenes[0], { ...main, scene_id: '旧对话' }] },
      { active, scenes: [scenes[0], scenes[0]] },
      { active: 'missing', scenes: [scenes[0]] },
      { active, scenes: [{ scene_id: active, scene_meta: { scene_label: ' ' } }] },
    ]) {
      const raw = saved(group);
      await writeFile(file, raw);
      await expect(sessions.load()).rejects.toThrow('对话目录无效');
      expect(await readFile(file, 'utf8')).toBe(raw);
      expect(sessions.current('alice')).toEqual(scenes[0]);
    }
  });

  it('opens the original main conversation and preserves all saved history across restarts', async () => {
    const directory = await profile();
    const fallback = await loadDesktopScene(directory, 'test');
    const main = { ...fallback, scene_id: 'desktop-previous-main' };
    const legacy = { ...main, scene_id: 'existing-bound-chat', scene_meta: { ...main.scene_meta, scene_label: '旧讨论' } };
    const oldMain = { ...main, scene_meta: { ...main.scene_meta, scene_label: 'desktop-mac' } };
    const saved = JSON.stringify({ version: 1, groups: { alice: { active: legacy.scene_id, scenes: [oldMain, legacy] } } });
    const file = path.join(directory, 'chat-sessions.json');
    await writeFile(file, saved);
    const sessions = new ChatSessions(directory, fallback);
    await sessions.load();
    expect(sessions.current('alice')).toEqual(main);
    expect(sessions.list('alice')).toEqual([main, legacy]);
    sessions.select('alice', legacy.scene_id);
    expect(sessions.current('alice')).toEqual(legacy);
    expect(() => sessions.select('bob', legacy.scene_id)).toThrow();
    expect(sessions.list('bob')).toEqual([fallback]);
    await sessions.load();
    expect(sessions.current('alice')).toEqual(main);
    expect(await readFile(file, 'utf8')).toBe(saved);
  });

  it('persists removal of a historical scene for one Being and falls back to the main scene', async () => {
    const directory = await profile();
    const main = await loadDesktopScene(directory, 'test');
    const legacy = { ...main, scene_id: 'existing-bound-chat' };
    const group = { active: main.scene_id, scenes: [main, legacy] };
    const file = path.join(directory, 'chat-sessions.json');
    const saved = JSON.stringify({ version: 1, groups: { alice: group, bob: group } });
    await writeFile(file, saved);
    const sessions = new ChatSessions(directory, main);
    await sessions.load();
    sessions.select('alice', legacy.scene_id);
    await expect(sessions.remove('alice', main.scene_id)).rejects.toThrow('主对话不能删除');
    await mkdir(file + '.tmp');
    await expect(sessions.remove('alice', legacy.scene_id)).rejects.toThrow();
    expect(sessions.current('alice')).toEqual(legacy);
    expect(await readFile(file, 'utf8')).toBe(saved);
    await rm(file + '.tmp', { recursive: true });

    await sessions.remove('alice', legacy.scene_id);
    expect(sessions.current('alice')).toEqual(main);
    await sessions.load();
    expect(sessions.list('alice')).toEqual([main]);
    expect(sessions.list('bob')).toEqual([main, legacy]);
    expect(() => sessions.select('alice', legacy.scene_id)).toThrow('本机没有这条对话');
  });

  it('rejects sends from the previously selected scene and snapshots identity before reading the body', async () => {
    const connection = parseConnection('https://fixture.test/alice/?token=fixture');
    let scene = { scene_id: 'desktop-a', scene_meta: { client: 'test', scene_label: 'A' } };
    const upstream = vi.fn(async (_url: unknown, init?: RequestInit) => Response.json(JSON.parse(String(init?.body))));
    const proxy = new ChatProxy(() => connection, upstream, () => scene);
    scene = { ...scene, scene_id: 'desktop-b' };
    const stale = await proxy.handle(new Request('beings://chat/api/chat/stream', { method: 'POST', headers: { 'X-Portal-Scene-Id': 'desktop-a' }, body: '{"message":"old"}' }));
    expect(stale.status).toBe(409);
    expect(upstream).not.toHaveBeenCalled();
    const sending = proxy.handle(new Request('beings://chat/api/chat/stream', { method: 'POST', headers: { 'X-Portal-Scene-Id': 'desktop-b' }, body: '{"message":"new","scene_id":"spoofed"}' }));
    scene = { ...scene, scene_id: 'desktop-c' };
    expect(await (await sending).json()).toMatchObject({ message: 'new', scene_id: 'desktop-b' });
  });
});
