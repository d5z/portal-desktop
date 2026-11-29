import { describe, expect, it, vi } from 'vitest';
import { parseConnection } from '../desktop/main/chat/connection';
import { ChatProxy } from '../desktop/main/chat/proxy';
import { gateMessageCap } from '../desktop/shared/work-gate-message';
import { scheduleMessageCap } from '../desktop/shared/work-schedule-message';

// S4d: a message of the client's own that the Being did not take uses up none of the chat's messages. The proxy is the
// real one; the Heart behind it is a stub upstream that the test makes unreachable, failing, slow, or well.

const connection = parseConnection('https://fixture.test/alice/?token=fixture');
const { endpoint } = connection;
const scene = { scene_id: 'desktop-main', scene_meta: { client: 'portal-desktop/test', scene_label: '桌面·测试' } };
const autoRunLimit = 1;

/** A Heart that cannot be reached: the connection fails. */
const unreachable = async () => { throw new TypeError('fetch failed'); };
/** A Heart that takes the message and runs a turn. */
const well = async () => new Response('data: {"type":"done"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });

function chat(heart: (url: string) => Promise<Response> = well) {
  const upstream = vi.fn((url: string | URL | Request) => heart(String(url)));
  const proxy = new ChatProxy(() => connection, upstream as unknown as typeof fetch, scene);
  /** The counts the proxy keeps for this chat, as they are. */
  const counts = () => {
    const { sent, scheduled } = (proxy as unknown as { gateChats: Map<string, { sent: number; scheduled: number }> }).gateChats.get(JSON.stringify([endpoint, scene.scene_id]))!;
    return { sent, scheduled };
  };
  return { proxy, upstream, counts, client: proxy.clientChat(endpoint, scene.scene_id) };
}

describe('the messages a chat may have from the client, when the Heart does not take one', () => {
  it('uses up none while the Heart cannot be reached, however many are tried, and all of them once it is back', async () => {
    let heart: () => Promise<Response> = unreachable;
    const { upstream, counts, client } = chat(() => heart());
    for (let attempt = 0; attempt < 5; attempt++) {
      expect(await client.send('门槛消息')).toBe(false);
      expect(await client.send('排程消息', autoRunLimit)).toBe(false);
    }
    // Every one of them was really tried, and none of them counts.
    expect(upstream).toHaveBeenCalledTimes(10);
    expect(counts()).toEqual({ sent: 0, scheduled: 0 });
    expect([client.spent(), client.spent(autoRunLimit)]).toEqual([false, false]);

    // The Heart is back: the chat still has every one of its messages, and stops at the same limits as before.
    heart = well;
    for (let taken = 0; taken < gateMessageCap; taken++) expect(await client.send('门槛消息')).toBe(true);
    expect(client.spent()).toBe(true);
    expect(await client.send('门槛消息')).toBe(false);
    for (let taken = 0; taken < scheduleMessageCap(autoRunLimit); taken++) expect(await client.send('排程消息', autoRunLimit)).toBe(true);
    expect(client.spent(autoRunLimit)).toBe(true);
    expect(await client.send('排程消息', autoRunLimit)).toBe(false);
    expect(counts()).toEqual({ sent: gateMessageCap, scheduled: scheduleMessageCap(autoRunLimit) });
    // The two that were refused at the limit never went out.
    expect(upstream).toHaveBeenCalledTimes(10 + gateMessageCap + scheduleMessageCap(autoRunLimit));
  });

  it('uses up none when the Heart answers with a failure, or when the send itself throws', async () => {
    let heart: () => Promise<Response> = async () => Response.json({ error: 'Heart is restarting' }, { status: 503 });
    const { proxy, upstream, counts, client } = chat(() => heart());
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await client.send('门槛消息')).toBe(false);
      expect(await client.send('排程消息', autoRunLimit)).toBe(false);
    }
    expect(upstream).toHaveBeenCalledTimes(6);
    expect(counts()).toEqual({ sent: 0, scheduled: 0 });

    const thrown = vi.spyOn(proxy, 'handle').mockRejectedValue(new Error('the proxy broke'));
    await expect(client.send('门槛消息')).rejects.toThrow('the proxy broke');
    await expect(client.send('排程消息', autoRunLimit)).rejects.toThrow('the proxy broke');
    expect(counts()).toEqual({ sent: 0, scheduled: 0 });
    thrown.mockRestore();
    heart = well;
    expect(await client.send('门槛消息')).toBe(true);
    expect(counts()).toEqual({ sent: 1, scheduled: 0 });
  });

  it('gives the last message to one of two sends made at once', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let heart: () => Promise<Response> = well;
    const { upstream, counts, client } = chat(() => heart());
    for (let taken = 0; taken < gateMessageCap - 1; taken++) expect(await client.send('门槛消息')).toBe(true);
    for (let taken = 0; taken < scheduleMessageCap(autoRunLimit) - 1; taken++) expect(await client.send('排程消息', autoRunLimit)).toBe(true);
    const before = upstream.mock.calls.length;

    // One of each kind is left. Two sends of each go out together, while the Heart is slow to answer.
    heart = async () => { await held; return well(); };
    const gates = [client.send('门槛消息'), client.send('门槛消息')];
    const schedules = [client.send('排程消息', autoRunLimit), client.send('排程消息', autoRunLimit)];
    // The place is taken before the Heart has answered: the second of each pair is refused without going out.
    expect(await gates[1]).toBe(false);
    expect(await schedules[1]).toBe(false);
    expect([client.spent(), client.spent(autoRunLimit)]).toEqual([true, true]);
    release();
    expect(await gates[0]).toBe(true);
    expect(await schedules[0]).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(before + 2);
    expect(counts()).toEqual({ sent: gateMessageCap, scheduled: scheduleMessageCap(autoRunLimit) });
  });

  it('gives the place back when the one that had it fails, and to nobody twice', async () => {
    let fail!: () => void;
    const failing = new Promise<Response>((_, reject) => { fail = () => reject(new TypeError('fetch failed')); });
    let heart: () => Promise<Response> = well;
    const { counts, client } = chat(() => heart());
    for (let taken = 0; taken < gateMessageCap - 1; taken++) expect(await client.send('门槛消息')).toBe(true);
    heart = () => failing;
    const [first, second] = [client.send('门槛消息'), client.send('门槛消息')];
    expect(await second).toBe(false);
    fail();
    expect(await first).toBe(false);
    // The one place is back, once.
    expect(counts()).toEqual({ sent: gateMessageCap - 1, scheduled: 0 });
    heart = well;
    expect(await client.send('门槛消息')).toBe(true);
    expect(await client.send('门槛消息')).toBe(false);
    expect(counts()).toEqual({ sent: gateMessageCap, scheduled: 0 });
  });

  it('still starts the counts again when the person acts, and a failed send from before does not reach into the new ones', async () => {
    let fail!: () => void;
    const failing = new Promise<Response>((_, reject) => { fail = () => reject(new TypeError('fetch failed')); });
    let heart: () => Promise<Response> = well;
    const { proxy, counts, client } = chat(() => heart());
    for (let taken = 0; taken < gateMessageCap; taken++) expect(await client.send('门槛消息')).toBe(true);
    expect(client.spent()).toBe(true);
    // The person answers a decision: the chat has all its messages again.
    proxy.clientChat(endpoint, scene.scene_id, true);
    expect(client.spent()).toBe(false);
    expect(counts()).toEqual({ sent: 0, scheduled: 0 });

    // A send is on its way when the person acts again, and then fails: what it gives back is not taken from the new counts.
    heart = () => failing;
    const late = client.send('门槛消息');
    expect(counts()).toEqual({ sent: 1, scheduled: 0 });
    proxy.clientChat(endpoint, scene.scene_id, true);
    fail();
    expect(await late).toBe(false);
    expect(counts()).toEqual({ sent: 0, scheduled: 0 });
  });
});
