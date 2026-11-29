import { afterEach, describe, expect, it } from 'vitest';
import { taskSaid } from '../desktop/shared/work-task';
import { withScenePortalNotice } from '../desktop/shared/scene-portal-context';
import { withWorkHere } from '../desktop/shared/work-here-block';
import { withComposerCommandContext } from '../desktop/renderer/chat/services/composer-command-context';
import { endpoint, hereItem, scene, scheduleFixture } from './work-schedule-fixture';

// S5a 1.3: a task the Being takes down in a conversation keeps the words of the person it came from, without being told to.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const origin = async (id: string) => (await fixture.stored()).items.find(row => row.id === id)!.origin;
  return { ...fixture, origin };
}

describe('the words a task came from', () => {
  it('are the message of the person the turn answers, cut to 200 characters, when the Being names none', async () => {
    const { atTask, say, settled, behave, origin } = await service();
    const noted: string[] = [];
    behave(async () => { noted.push((await atTask('note', { title: '做活动报名页', checks: ['手机上能填完'] })).item_id); });
    await say('周五前把活动报名页做出来，手机上要能填完。');
    await settled();
    expect(await origin(noted[0])).toEqual({ sceneId: scene.scene_id, excerpt: '周五前把活动报名页做出来，手机上要能填完。' });

    const long = '报名页的事：' + '每一栏都要在手机上点得到；'.repeat(30);
    expect(long.length).toBeGreaterThan(200);
    await say(long);
    await settled();
    expect(await origin(noted[1])).toEqual({ sceneId: scene.scene_id, excerpt: long.slice(0, 200) });
  });

  it('are what the Being said they are when it names them, and the answer shows what was kept', async () => {
    const { atTask, say, settled, behave, origin } = await service();
    const replies: Record<string, any>[] = [];
    behave(async () => { replies.push(await atTask('note', { title: '订会议室', origin: { messageRef: 'msg_41', excerpt: '周三下午要一间能坐十个人的' } })); });
    await say('帮我看看这周的安排。');
    await settled();
    expect(replies[0].origin).toEqual({ sceneId: scene.scene_id, messageRef: 'msg_41', excerpt: '周三下午要一间能坐十个人的' });
    expect(await origin(replies[0].item_id)).toEqual(replies[0].origin);
  });

  it('do not include what the client put around the message for the Being', async () => {
    const { atTask, say, settled, behave, origin, inHand } = await service();
    // In front: the scene notice, 我在哪 and the scene line. Behind: the contexts of the client.
    const typed = '把导出的表头改成中文';
    expect(taskSaid(withScenePortalNotice(withWorkHere(typed, '目标：「x」（work_1）\n另外：排队 0 件'), scene))).toBe(typed);
    expect(taskSaid(`【新消息来自 scene「桌面·测试」】\n\n${typed}`)).toBe(typed);
    expect(taskSaid(withComposerCommandContext(`/work ${typed}`, false, undefined, undefined, scene.scene_id))).toBe(`/work ${typed}`);
    expect(taskSaid(`${typed}\n\n[客户端本地文件预览]\n…\n[/客户端本地文件预览]\n\n[客户端界面操作]\n…\n[/客户端界面操作]`)).toBe(typed);
    expect(taskSaid('  \n')).toBe('');

    // The same on a real send, with a task in the Being's hands so that 我在哪 rides in front of the message.
    const held = await inHand('做活动报名页');
    const noted: string[] = [];
    behave(async message => {
      expect(hereItem(message)).toBe(held);
      noted.push((await atTask('note', { title: '改表头' })).item_id);
      await atTask('end', { item_id: held, outcome: 'drop', reason: '先记下新的事' });
    });
    await say(withComposerCommandContext(`/work ${typed}`, false, undefined, undefined, scene.scene_id));
    await settled();
    expect(await origin(noted[0])).toEqual({ sceneId: scene.scene_id, excerpt: `/work ${typed}` });
  });

  it('are left empty, with no error, when there is no message of the person to take them from', async () => {
    const fixture = await service();
    const { atTask, say, settled, behave, origin, inHand, clientSent } = fixture;
    // Outside any turn: only the conversation is known.
    const before = await atTask('note', { title: '整理照片' });
    expect(before).toMatchObject({ ok: true, origin: { sceneId: scene.scene_id } });

    // In the turn of a message the client sent itself, here a gate message, the person said nothing.
    const held = await inHand('做活动报名页');
    const noted: string[] = [];
    behave(async message => {
      if (!clientSent().includes(message)) return;
      noted.push((await atTask('note', { title: '补一张海报' })).item_id);
      await atTask('end', { item_id: held, outcome: 'drop', reason: '今天做不完' });
    });
    await say('报名页做得怎么样了？');
    await settled();
    expect(clientSent()).toHaveLength(1);
    expect(await origin(noted[0])).toEqual({ sceneId: scene.scene_id });

    // Once the turn has ended its words are gone: a task taken down later does not come from them.
    behave(() => {});
    await say('顺便问一下，今天几号？');
    await settled();
    const after = await atTask('note', { title: '买胶带' });
    expect(await origin(after.item_id)).toEqual({ sceneId: scene.scene_id });
    // The number of the message is never filled in by the client: Heart has not given it one when the turn starts.
    for (const id of [before.item_id, noted[0], after.item_id]) expect(await origin(id)).not.toHaveProperty('messageRef');

    // A turn that broke off never ended, so its words are still there. A message the client sends next is not the person's: they go then.
    const { network } = fixture;
    await network.turnStart(endpoint, scene.scene_id, '这一轮断在半路。');
    expect(await origin((await atTask('note', { title: '断之前记的' })).item_id)).toEqual({ sceneId: scene.scene_id, excerpt: '这一轮断在半路。' });
    await network.turnStart(endpoint, scene.scene_id);
    expect(await origin((await atTask('note', { title: '客户端消息那一轮记的' })).item_id)).toEqual({ sceneId: scene.scene_id });
  });

  it('are kept apart by conversation', async () => {
    const { network, say, settled, behave, origin } = await service();
    const noted: string[] = [];
    behave(async () => {
      // A command from another conversation of the same Being, while this turn is still open.
      noted.push(JSON.parse(await network.task('note {"title":"别处的事"}', undefined, 'other-scene')).item_id);
    });
    await say('这句话只属于这个对话。');
    await settled();
    expect(await origin(noted[0])).toEqual({ sceneId: 'other-scene' });
  });
});
