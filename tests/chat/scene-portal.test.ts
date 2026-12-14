import { describe, expect, it } from 'vitest';
import type { ChatScene } from '../../desktop/shared/chat/scenes';
import type { PortalState } from '../../desktop/shared/host/portal';
import { withComposerCommandContext } from '../../desktop/renderer/chat/services/composer-command-context';
import { withScenePortal } from '../../desktop/main/chat/scene-portal';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { parseConnection } from '../../desktop/main/chat/connection';
import { stripClientMessageContext } from '../../desktop/renderer/chat/services/local-file-context';

describe('scene Portal identity', () => {
  const connection = parseConnection('https://fixture.test/alice/?token=fixture');
  const a: ChatScene = { scene_id: 'desktop-a', scene_meta: { client: 'test', scene_label: 'A' } };
  const b: ChatScene = { scene_id: 'desktop-b', scene_meta: { client: 'test', scene_label: 'B' } };
  const portal: PortalState = { portalName: 'laptop', beingEndpoint: connection.endpoint, phase: 'connected', message: '', logs: [] };

  it('uses the launched identity and status, drops stale bindings for another Being', () => {
    const bound = withScenePortal(a, portal, connection.endpoint)!;
    expect(bound.scene_meta).toMatchObject({ portal_name: 'laptop', portal_status: 'connected' });
    expect(withScenePortal(a, { ...portal, phase: 'stopped' }, connection.endpoint)?.scene_meta.portal_status).toBe('stopped');
    expect(withScenePortal(bound, portal, 'https://fixture.test/bob')).toEqual(a);
    expect(withScenePortal(bound, { phase: 'stopped', message: '', logs: [] }, connection.endpoint)).toEqual(a);
    expect(a.scene_meta).not.toHaveProperty('portal_name');
  });

  it('binds sends and old-scene followups to live Portal metadata without changing message text', async () => {
    let current = a;
    let runtime = portal;
    const proxy = new ChatProxy(() => connection,
      async (_url, init) => Response.json(await new Request('https://fixture.test', init).json()),
      () => withScenePortal(current, runtime, connection.endpoint),
      id => withScenePortal([a, b].find(scene => scene.scene_id === id), runtime, connection.endpoint));
    async function send(sceneId: string) {
      const result = await proxy.handle(new Request('beings://chat/api/chat/stream', {
        method: 'POST', headers: { 'X-Portal-Scene-Id': sceneId },
        body: JSON.stringify({ message: '生成一个 HTML', scene_meta: { portal_name: 'spoofed' } }),
      }));
      expect(result.status).toBe(200);
      return result.json();
    }
    expect(await send(a.scene_id)).toEqual({ message: '生成一个 HTML', ...withScenePortal(a, runtime, connection.endpoint) });
    current = b;
    runtime = { ...portal, portalName: 'new-laptop', phase: 'starting' };
    expect((await send(b.scene_id)).scene_meta).toMatchObject({ scene_label: 'B', portal_name: 'new-laptop', portal_status: 'starting' });
    expect((await send(a.scene_id)).scene_meta).toMatchObject({ scene_label: 'A', portal_name: 'new-laptop' });
  });

  it('resolves a Work origin by its hidden reference and scene, including identical visible requests', async () => {
    const ref = 'f203f66f-eecc-4ac4-becc-b29fedd9dd73';
    const content = '做同一件事\n\n[客户端斜杠功能上下文]\n事项消息标识 ' + ref + '。';
    const messages = [
      { role: 'user', seq: 8, scene_id: a.scene_id, content: '做同一件事' },
      { role: 'user', seq: 9, scene_id: b.scene_id, content },
      { role: 'user', seq: 10, scene_id: a.scene_id, content },
    ];
    let reads = 0;
    const proxy = new ChatProxy(() => connection, async () => { reads++; return Response.json({ messages }); });
    const signal = new AbortController().signal;
    expect(await proxy.workChatSource('another', a.scene_id, ref, signal)).toBeUndefined();
    expect(await proxy.workChatSource(connection.endpoint, a.scene_id, ref, signal)).toEqual({ sceneId: a.scene_id, seq: 10 });
    expect(await proxy.workChatSource(connection.endpoint, a.scene_id, ref, signal)).toEqual({ sceneId: a.scene_id, seq: 10 });
    expect(reads).toBe(1);
    messages.push({ ...messages[1], seq: 11 });
    expect(await proxy.workChatSource(connection.endpoint, b.scene_id, ref, signal)).toBeUndefined();
  });

  it('announces first send, scene changes and Portal changes, retries failed announcements, and hides the cue in history', async () => {
    let current = a;
    let runtime = portal;
    let status = 200;
    const sent: any[] = [];
    const proxy = new ChatProxy(() => connection, async (_url, init) => {
      const body = await new Request('https://fixture.test', init).json();
      sent.push(body);
      return Response.json({}, { status });
    }, () => withScenePortal(current, runtime, connection.endpoint), undefined, true);
    const send = async (text = '继续') => {
      const response = await proxy.handle(new Request('beings://chat/api/chat/stream', {
        method: 'POST', body: JSON.stringify({ message: text }),
      }));
      await response.text();
      return sent.at(-1).message as string;
    };
    const plainWork = withComposerCommandContext('/work 查进度', false);
    expect(plainWork).toContain('用 portal_work 处理事项');
    expect(await send(plainWork)).toBe(plainWork);
    const besideGoal = withComposerCommandContext('/work 查进度', false, undefined, undefined, a.scene_id, undefined, 'goal.get id=goal_a');
    expect(besideGoal).toContain('goal.get id=goal_a');
    expect(await send(besideGoal)).toBe(besideGoal);
    expect(sent.at(-1).scene_id).toBe(a.scene_id);
    const review = '结合之前讨论的产品定位，帮我审阅这篇飞书文章';
    const first = await send(review);
    expect(first).toContain('场景 ID：desktop-a；本机 Portal：laptop；状态：已连接');
    expect(first).toContain('portal_client {"operation":"/help"}');
    expect(first).not.toMatch(/subagent|子代理|委派|派发|kit_prepare_tool_enablement|confirmation_required/i);
    expect(first).not.toMatch(/portal_work|@work|\/work|事项|派发轮|启动回执|汇总交付/);
    expect(first).toContain('kit_search_tools');
    expect(first).toContain('portal_status');
    expect(first).toContain('portal_exec');
    expect(first).toContain('python3、node 和 pnpm');
    expect(first).not.toMatch(/\bpi\b/i);
    expect(stripClientMessageContext(first)).toBe(review);
    expect(await send()).toBe('继续');
    // A restart/reconnect can finish between sends with the same name/status.
    proxy.portalStateChanged();
    expect(await send()).toContain('本机 Portal：laptop');
    expect(await send()).toBe('继续');
    current = b;
    expect(await send()).toContain('场景 ID：desktop-b');
    runtime = { ...portal, portalName: 'new-laptop', phase: 'starting' };
    status = 503;
    expect(await send()).toContain('本机 Portal：new-laptop；状态：启动中');
    status = 202;
    expect(await send()).toContain('本机 Portal：new-laptop；状态：启动中');
    expect(await send()).toBe('继续');
    runtime = { ...runtime, phase: 'connected' };
    expect(await send()).toContain('状态：已连接');
    current = a;
    const transitioned = await send('【新消息来自 scene「A · ID: desktop-a」】\n\n继续');
    expect(transitioned).not.toContain('新消息来自');
    expect(stripClientMessageContext(transitioned)).toBe('继续');
    runtime = { phase: 'stopped', message: '', logs: [] };
    const offline = await send();
    expect(offline).toContain('本机 Portal：未确认');
    expect(offline).not.toContain('portal_exec');
    expect(await send(first)).toBe(review);
  });
});
