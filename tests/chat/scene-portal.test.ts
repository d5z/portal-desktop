import { describe, expect, it, vi } from 'vitest';
import type { ChatScene } from '../../desktop/shared/chat/scenes';
import { attachmentContextHeading, fitsInlineGuide } from '../../desktop/shared/chat/guide';
import type { PortalState } from '../../desktop/shared/host/portal';
import { composerGuide } from '../../desktop/renderer/chat/services/composer-command-context';
import { withScenePortal } from '../../desktop/main/chat/scene-portal';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { readParsed } from '../../desktop/renderer/chat/attachments/services/attachments';
import { parseConnection } from '../../desktop/main/chat/connection';
import { stripClientMessageContext } from '../../desktop/renderer/chat/services/local-file-context';

describe('scene Portal identity', () => {
  const connection = parseConnection('https://fixture.test/alice/?token=fixture');
  const a: ChatScene = { scene_id: 'desktop-a', scene_meta: { client: 'test', scene_label: 'A' } };
  const b: ChatScene = { scene_id: 'desktop-b', scene_meta: { client: 'test', scene_label: 'B' } };
  const portal: PortalState = {
    portalName: 'laptop',
    beingEndpoint: connection.endpoint,
    phase: 'connected',
    message: '',
    logs: [],
  };

  describe('computer approval turn', () => {
    const request = (scene = a, signal?: AbortSignal) =>
      new Request('beings://chat/api/chat/stream', {
        method: 'POST',
        headers: { 'X-Portal-Scene-Id': scene.scene_id },
        body: JSON.stringify({ message: 'Check the window', scene_id: 'spoofed' }),
        signal,
      });

    it('uses one local identity per validated send and ends it on EOF or reader error', async () => {
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      let current = { ...connection, homeAccountId: 'first' };
      const proxy = new ChatProxy(
        () => current,
        async () =>
          new Response(
            new ReadableStream({
              start: (out) => {
                stream = out;
              },
            }),
          ),
        a,
      );
      const turn = () => proxy.computerTurn(connection.endpoint, a.scene_id);
      const pending = proxy.handle(request());
      expect(turn()).toBeUndefined();
      const first = await pending;
      const identity = turn();
      expect(identity?.aborted).toBe(false);
      expect(turn()).toBe(identity);
      expect(proxy.computerTurn(connection.endpoint, 'spoofed')).toBeUndefined();
      expect(proxy.computerTurn('another', a.scene_id)).toBeUndefined();
      current = { ...current, homeAccountId: 'second' };
      expect(turn()).toBeUndefined();
      stream.close();
      await first.text();
      expect(identity?.aborted).toBe(true);
      current = { ...current, homeAccountId: 'first' };
      expect(turn()).toBeUndefined();

      const second = await proxy.handle(request());
      const replacement = turn();
      expect(replacement).not.toBe(identity);
      expect(replacement?.aborted).toBe(false);
      stream.error(new Error('connection lost'));
      await expect(second.text()).rejects.toThrow('connection lost');
      expect(replacement?.aborted).toBe(true);
      expect(turn()).toBeUndefined();
    });

    it('never revives a superseded grant and leaves other rooms and streams alone', async () => {
      const proxy = new ChatProxy(
        () => connection,
        async () => new Response(new ReadableStream()),
        a,
        (id) => (id === b.scene_id ? b : undefined),
      );
      const turn = (scene = a) => proxy.computerTurn(connection.endpoint, scene.scene_id);
      const first = await proxy.handle(request());
      const initial = turn();
      const other = await proxy.handle(request(b));
      const independent = turn(b);
      expect(turn()).toBe(initial);
      expect(initial?.aborted).toBe(false);
      const second = proxy.handle(request());
      expect(initial?.aborted).toBe(true);
      expect(turn()).toBeUndefined();
      const overlap = await second;
      expect(turn()).toBeUndefined();
      await overlap.body!.cancel();
      expect(turn()).toBeUndefined();
      expect(turn(b)).toBe(independent);
      expect(independent?.aborted).toBe(false);
      await first.body!.cancel();
      proxy.abortAll();
      expect(independent?.aborted).toBe(true);
      await other.body!.cancel();
    });

    it('revokes only the computer grant when a reply completes before the stream', async () => {
      const proxy = new ChatProxy(
        () => connection,
        async (url) =>
          String(url).includes('/history')
            ? Response.json({
                messages: [
                  { role: 'user', scene_id: a.scene_id, seq: 9, content: 'Check the window' },
                ],
              })
            : new Response(new ReadableStream()),
        a,
      );
      const response = await proxy.handle(request());
      const grant = proxy.computerTurn(connection.endpoint, a.scene_id);
      proxy.endComputerTurn('other', a.scene_id);
      proxy.endComputerTurn(connection.endpoint, b.scene_id);
      expect(grant?.aborted).toBe(false);
      proxy.endComputerTurn(connection.endpoint, a.scene_id);
      expect(grant?.aborted).toBe(true);
      expect(proxy.computerTurn(connection.endpoint, a.scene_id)).toBeUndefined();
      expect(proxy.sending).toBe(true);
      expect(
        await proxy.workChatSource(
          connection.endpoint,
          a.scene_id,
          undefined,
          new AbortController().signal,
        ),
      ).toEqual({ sceneId: a.scene_id, seq: 9 });
      await response.body!.cancel();
    });

    it('treats a send still being prepared as an overlap even when it validates last', async () => {
      const proxy = new ChatProxy(
        () => connection,
        async () => new Response(new ReadableStream()),
        a,
      );
      const turn = () => proxy.computerTurn(connection.endpoint, a.scene_id);
      const slow = request();
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const read = slow.arrayBuffer.bind(slow);
      vi.spyOn(slow, 'arrayBuffer').mockImplementation(async () => {
        await gate;
        return read();
      });
      const pending = proxy.handle(slow);
      const latest = await proxy.handle(request());
      expect(turn()).toBeUndefined();
      resume();
      const original = await pending;
      expect(turn()).toBeUndefined();
      await latest.body!.cancel();
      expect(turn()).toBeUndefined();
      await original.body!.cancel();
    });

    it('ends on request abort or response cancellation, including during overlap', async () => {
      const proxy = new ChatProxy(
        () => connection,
        async () => new Response(new ReadableStream()),
        a,
      );
      const turn = () => proxy.computerTurn(connection.endpoint, a.scene_id);
      const controller = new AbortController();
      const first = await proxy.handle(request(a, controller.signal));
      const identity = turn();
      controller.abort();
      expect(identity?.aborted).toBe(true);
      expect(turn()).toBeUndefined();
      await first.body!.cancel();
      const second = await proxy.handle(request());
      const third = await proxy.handle(request());
      expect(turn()).toBeUndefined();
      await second.body!.cancel();
      const active = turn();
      expect(active?.aborted).toBe(false);
      await third.body!.cancel();
      expect(active?.aborted).toBe(true);
      expect(turn()).toBeUndefined();
    });

    it.each([202, 409])('retires the permission scope on HTTP %s', async (status) => {
      const proxy = new ChatProxy(
        () => connection,
        async () => new Response('receipt', { status }),
        a,
      );
      const response = await proxy.handle(request());
      expect(proxy.computerTurn(connection.endpoint, a.scene_id)).toBeUndefined();
      expect(await response.text()).toBe('receipt');
    });
  });

  it('validates Heart image blocks before forwarding the native content body', async () => {
    const headers: (string | null)[] = [];
    const proxy = new ChatProxy(() => connection, async (_url, init) => {
      headers.push(new Headers(init?.headers).get('X-Portal-Submission'));
      return Response.json(JSON.parse(String(init?.body)));
    }, a);
    const submit = vi.fn(async () => ({id:'image-caption',close:vi.fn()}));
    proxy.onSubmission = submit;
    const send = (body: object) => proxy.handle(new Request('beings://chat/api/chat/stream', {
      method: 'POST', body: JSON.stringify(body),
    }));
    const image = {type:'image',media_type:'image/png',data:'YWJj'};
    const content = [{type:'text',text:'看图'},image];
    const result = await send({content,scene_id:'other',scene_meta:{attachment_sources:[{token:'local'}]}});
    expect(await result.json()).toEqual({...a,content});
    expect(submit).toHaveBeenCalledWith(connection,a.scene_id,'看图',expect.any(AbortSignal),undefined,undefined);
    expect(await (await send({content:[image]})).json()).toEqual({...a,content:[image]});
    expect(headers).toEqual(['image-caption','image-caption']);
    expect(submit).toHaveBeenLastCalledWith(connection,a.scene_id,expect.stringMatching(/^(Image|图片)$/),expect.any(AbortSignal),undefined,undefined);
    for (const body of [
      {content:[]}, {content,message:'duplicate'}, {content:[{...image,data:'data:image/png;base64,YWJj'}]},
      {content:[{...image,media_type:'text/plain'}]}, {content:[{type:'image',url:'https://fixture.test'}]},
    ]) expect((await send(body)).status).toBe(400);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it('uses the launched identity and status, drops stale bindings for another Being', () => {
    const bound = withScenePortal(a, portal, connection.endpoint)!;
    expect(bound.scene_meta).toMatchObject({ portal_name: 'laptop', portal_status: 'connected' });
    expect(
      withScenePortal(a, { ...portal, phase: 'stopped' }, connection.endpoint)?.scene_meta
        .portal_status,
    ).toBe('stopped');
    expect(withScenePortal(bound, portal, 'https://fixture.test/bob')).toEqual(a);
    expect(
      withScenePortal(bound, { phase: 'stopped', message: '', logs: [] }, connection.endpoint),
    ).toEqual(a);
    expect(a.scene_meta).not.toHaveProperty('portal_name');
  });

  it('binds sends and old-scene followups to live Portal metadata without changing message text', async () => {
    let current = a;
    let runtime = portal;
    const proxy = new ChatProxy(
      () => connection,
      async (_url, init) => Response.json(await new Request('https://fixture.test', init).json()),
      () => withScenePortal(current, runtime, connection.endpoint),
      (id) =>
        withScenePortal(
          [a, b].find((scene) => scene.scene_id === id),
          runtime,
          connection.endpoint,
        ),
      true,
    );
    async function send(sceneId: string) {
      const result = await proxy.handle(
        new Request('beings://chat/api/chat/stream', {
          method: 'POST',
          headers: { 'X-Portal-Scene-Id': sceneId },
          body: JSON.stringify({
            message: '生成一个 HTML',
            scene_meta: { portal_name: 'spoofed' },
          }),
        }),
      );
      expect(result.status).toBe(200);
      return result.json();
    }
    expect(await send(a.scene_id)).toEqual({
      message: '生成一个 HTML',
      ...a,
      scene_meta: { ...a.scene_meta, guide: expect.stringContaining('laptop（已连接）') },
    });
    current = b;
    runtime = { ...portal, portalName: 'new-laptop', phase: 'starting' };
    expect((await send(b.scene_id)).scene_meta).toMatchObject({
      scene_label: 'B',
      guide: expect.stringContaining('new-laptop（启动中）'),
    });
    expect((await send(a.scene_id)).scene_meta).toMatchObject({
      scene_label: 'A',
      guide: expect.stringContaining('new-laptop'),
    });
  });

  const ref = 'f203f66f-eecc-4ac4-becc-b29fedd9dd73';
  const row = { role: 'user', scene_id: a.scene_id, content: 'Prepare notes' };

  it('resolves a Work origin from structured image history with an inline source marker', async () => {
    const messages = [{ ...row, seq: 9, scene_meta: { client_ref: 'img_' + crypto.randomUUID(), guide: '事项消息标识 ' + ref + '。' },
      content: [{type:'text', text:'task'}, {type:'image', media_type:'image/png', data:'YWJj'}] }];
    const proxy = new ChatProxy(() => connection, async () => Response.json({ messages }));
    expect(await proxy.workChatSource(connection.endpoint, a.scene_id, ref, new AbortController().signal))
      .toEqual({ sceneId: a.scene_id, seq: 9 });
  });

  it('resolves a Work origin by its hidden reference and scene, including identical visible requests', async () => {
    const content = '做同一件事\n\n[客户端斜杠功能上下文]\n事项消息标识 ' + ref + '。';
    const messages = [
      { role: 'user', seq: 8, scene_id: a.scene_id, content: '做同一件事' },
      { role: 'user', seq: 9, scene_id: b.scene_id, content },
      { role: 'user', seq: 10, scene_id: a.scene_id, content },
    ];
    let reads = 0;
    const proxy = new ChatProxy(
      () => connection,
      async () => {
        reads++;
        return Response.json({ messages });
      },
    );
    const signal = new AbortController().signal;
    expect(await proxy.workChatSource('another', a.scene_id, ref, signal)).toBeUndefined();
    expect(await proxy.workChatSource(connection.endpoint, a.scene_id, ref, signal)).toEqual({
      sceneId: a.scene_id,
      seq: 10,
    });
    expect(await proxy.workChatSource(connection.endpoint, a.scene_id, ref, signal)).toEqual({
      sceneId: a.scene_id,
      seq: 10,
    });
    expect(reads).toBe(1);
    messages.push({ ...messages[1], seq: 11 });
    expect(
      await proxy.workChatSource(connection.endpoint, b.scene_id, ref, signal),
    ).toBeUndefined();
  });

  it('isolates a cached Work reference across Home accounts sharing an endpoint', async () => {
    let current = { ...connection, homeAccountId: 'first' };
    const proxy = new ChatProxy(
      () => current,
      async () => {
        const seq = current.homeAccountId === 'first' ? 7 : 12;
        return Response.json({ messages: [{ ...row, seq, scene_meta: { client_ref: ref } }] });
      },
    );
    const read = (signal = new AbortController().signal) =>
      proxy.workChatSource(connection.endpoint, a.scene_id, ref, signal);
    expect(await read()).toEqual({ sceneId: a.scene_id, seq: 7 });
    current = { ...connection, homeAccountId: 'second' };
    expect(await read()).toEqual({ sceneId: a.scene_id, seq: 12 });
    expect(await read(AbortSignal.abort())).toBeUndefined();
  });

  it('cancels in-flight Work history and never repopulates the reference cache after disconnect', async () => {
    let upstream: AbortSignal | undefined;
    let seq = 7;
    const proxy = new ChatProxy(
      () => connection,
      async (_, init) => {
        upstream = init?.signal ?? undefined;
        return Response.json({ messages: [{ ...row, seq, scene_meta: { client_ref: ref } }] });
      },
    );
    const read = () =>
      proxy.workChatSource(connection.endpoint, a.scene_id, ref, new AbortController().signal);
    const pending = read();
    proxy.abortAll();
    expect(await pending).toBeUndefined();
    expect(upstream?.aborted).toBe(true);
    seq = 12;
    expect(await read()).toEqual({ sceneId: a.scene_id, seq: 12 });
  });

  it.each(['Being change', 'Home account change', 'disconnect'])(
    'discards a live Work source lookup on %s',
    async (change) => {
      let current = { ...connection, homeAccountId: 'first' };
      const proxy = new ChatProxy(
        () => current,
        async (url) =>
          String(url).includes('/history')
            ? Response.json({ messages: [{ ...row, seq: 7 }] })
            : new Response(new ReadableStream()),
        a,
      );
      const stream = await proxy.handle(
        new Request('beings://chat/api/chat/stream', {
          method: 'POST',
          body: JSON.stringify({ message: row.content }),
        }),
      );
      const signal = new AbortController().signal;
      const read = () => proxy.workChatSource(connection.endpoint, a.scene_id, undefined, signal);
      expect(await read()).toEqual({ sceneId: a.scene_id, seq: 7 });
      const pending = read();
      if (change === 'Being change') current = { ...current, endpoint: 'https://fixture.test/bob' };
      else if (change === 'Home account change') current = { ...current, homeAccountId: 'second' };
      else proxy.abortAll();
      expect(await pending).toBeUndefined();
      expect(await read()).toBeUndefined();
      await stream.body!.cancel();
    },
  );

  it.each(['', '/subagent '])('keeps %scomputer use routing in the outgoing guide even when attachments are paged', async prefix => {
    const proxy = new ChatProxy(
      () => connection,
      async (_url, init) => Response.json(JSON.parse(String(init?.body))),
      () => withScenePortal(a, { ...portal, portalName: '测'.repeat(128), phase: 'running' }, connection.endpoint),
      undefined, true,
    );
    const send = async (message: string, guide: string) => {
      const response = await proxy.handle(new Request('beings://chat/api/chat/stream', {
        method: 'POST', body: JSON.stringify({ message, scene_meta:{guide} }),
      }));
      const body = await response.json();
      expect(body.message).toBe(message);
      expect(fitsInlineGuide(body.scene_meta.guide)).toBe(true);
      return body.scene_meta.guide as string;
    };
    const message = prefix + '/computer use 在后台查看 Chrome';
    const guide = composerGuide(message, false);
    const check = (sent: string) => {
      expect(sent).toContain(guide.split('\n', 1)[0]);
      expect(sent).toContain('operation=computer.batch');
      expect(sent).toContain('snapshot.elements');
      expect(sent).toContain('action.draftStatus');
      expect(sent.includes('portal_client capability=computer')).toBe(!prefix);
      expect(sent.includes('内置 Pi 子任务')).toBe(Boolean(prefix));
    };
    const plain = await send(message, guide);
    check(plain);
    expect(plain).toContain('text_mismatch');
    expect(plain).not.toContain('scene.context');
    const large = guide + '\n' + attachmentContextHeading + '\n' + '附件正文'.repeat(500);
    const paged = await send(message, large);
    check(paged);
    expect(paged).not.toContain('附件正文');
    const id = /"id":"([^"]+)"/.exec(paged)![1];
    expect(JSON.parse(proxy.sceneContext(connection.endpoint, a.scene_id, id)).text).toBe(large);
    const quoted = await send('查看附件', attachmentContextHeading + '\n' + large);
    expect(quoted).not.toContain('portal_computer');
    expect(await send('继续', '')).not.toContain('portal_computer');
  });

  it('sends changed guides per room, resets transient instructions and retries failed changes', async () => {
    let current = a;
    let status = 200;
    const proxy = new ChatProxy(
      () => connection,
      async (_url, init) => Response.json(JSON.parse(String(init?.body)), { status }),
      () => withScenePortal(current, portal, connection.endpoint),
      undefined,
      true,
    );
    async function send(message = '继续') {
      const response = await proxy.handle(
        new Request('beings://chat/api/chat/stream', {
          method: 'POST',
          body: JSON.stringify({
            message,
            scene_meta: {
              client: 'fake',
              scene_label: 'fake',
              guide: composerGuide(message, false),
            },
          }),
        }),
      );
      const body = await response.json();
      expect(body.message).toBe(message);
      expect(body.scene_id).toBe(current.scene_id);
      expect(body.scene_meta).toMatchObject(current.scene_meta);
      return body.scene_meta.guide;
    }
    const first = await send();
    expect(first).toContain('portal_client');
    expect(first).toContain('设置 → 应用');
    expect(first.length).toBeLessThan(140);
    expect(await send()).toBeUndefined();
    current = b;
    expect(await send()).toBe(first);
    current = a;
    expect(await send()).toBeUndefined();
    status = 503;
    const failed = await send('/ui 画图');
    expect(failed).toContain('智能 UI 协议');
    status = 202;
    expect(await send('/ui 画图')).toBe(failed);
    expect(await send()).toBe(first);
    expect(await send()).toBeUndefined();
    proxy.portalStateChanged();
    expect(await send()).toBe(first);
    const legacy = '【客户端场景与 Portal：旧版】\n\n原话';
    expect(stripClientMessageContext(legacy)).toBe('原话');
    expect(await send(legacy)).toBeUndefined();
  });

  it('finishes paging a parsed attachment cut at an emoji without repeating the last cursor', async () => {
    const text = 'x'.repeat(99995);
    const parsed = await readParsed(
      async () =>
        Response.json({
          attachment_id: 'att_one',
          parse_result_id: 'result_one',
          complete: true,
          total_segments: 1,
          segments: [{ text: text + '🌿more' }],
          next_cursor: null,
        }),
      'att_one',
      'result_one',
    );
    expect(parsed.truncated).toBe(true);
    const proxy = new ChatProxy(
      () => connection,
      async (_, init) => Response.json(JSON.parse(String(init?.body))),
      a,
    );
    const read = async (guide: string) => {
      const body = await (
        await proxy.handle(
          new Request('beings://chat/api/chat/stream', {
            method: 'POST',
            body: JSON.stringify({
              message: '查看附件',
              scene_meta: { guide, client_ref: 'msg_' + 'a'.repeat(64) },
            }),
          }),
        )
      ).json();
      let id = /"id":"([^"]+)"/.exec(body.scene_meta.guide)![1];
      let result = '';
      while (id) {
        const page = JSON.parse(proxy.sceneContext(connection.endpoint, a.scene_id, id));
        expect(page.next_id).not.toBe(id);
        result += page.text;
        id = page.next_id;
      }
      return result;
    };
    expect(await read(parsed.text)).toBe('\n{}\n' + text);
    expect(parsed.text).toBe('\n{}\n' + text);
    const legacy = 'x'.repeat(8000) + '\ud83c';
    expect(await read(legacy)).toBe(legacy);
  });

  it('pages oversized data only in its owning scene and releases it on disconnect', async () => {
    const proxy = new ChatProxy(
      () => connection,
      async (_url, init) => Response.json(JSON.parse(String(init?.body))),
      a,
    );
    const guide = 'x'.repeat(7999) + '🌿' + '后半段'.repeat(1100);
    const send = () =>
      proxy.handle(
        new Request('beings://chat/api/chat/stream', {
          method: 'POST',
          body: JSON.stringify({
            message: '查看附件',
            scene_meta: { guide, client_ref: 'msg_' + 'a'.repeat(64) },
          }),
        }),
      );
    const body = await (await send()).json();
    expect((await (await send()).json()).scene_meta.guide).toBeUndefined();
    expect(body.message).toBe('查看附件');
    expect(body.scene_meta.guide.length).toBeLessThan(180);
    const id = body.scene_meta.guide.match(/"id":"([^"]+)"/)[1];
    const read = (id: string) =>
      JSON.parse(proxy.sceneContext(connection.endpoint, a.scene_id, id));
    const first = read(id);
    expect(first.text + read(first.next_id).text).toBe(guide);
    expect(() => proxy.sceneContext(connection.endpoint, b.scene_id, id)).toThrow();
    expect(() => proxy.sceneContext('another', a.scene_id, id)).toThrow();
    proxy.abortAll();
    expect(() => read(id)).toThrow();
  });

  it('keeps the Work source in history when an attachment occupies client_ref and requires paging', async () => {
    const messages: unknown[] = [];
    const proxy = new ChatProxy(
      () => connection,
      async (url, init) =>
        String(url).includes('/history')
          ? Response.json({ messages })
          : Response.json(JSON.parse(String(init?.body))),
      a,
    );
    const message = '/work /doc 起草方案';
    const client_ref = 'msg_' + 'a'.repeat(64);
    const guide = [
      composerGuide(message, false),
      attachmentContextHeading,
      '内容'.repeat(1000),
    ].join('\n');
    const response = await proxy.handle(
      new Request('beings://chat/api/chat/stream', {
        method: 'POST',
        body: JSON.stringify({ message, scene_meta: { guide, client_ref } }),
      }),
    );
    const body = await response.json();
    expect(body.message).toBe(message);
    expect(body.scene_meta.client_ref).toBe(client_ref);
    const page = /"id":"([^"]+)"/.exec(body.scene_meta.guide)![1];
    expect(JSON.parse(proxy.sceneContext(connection.endpoint, a.scene_id, page)).text).toContain(
      guide,
    );
    const ref = /事项消息标识 ([0-9a-f-]{36})/.exec(body.scene_meta.guide)?.[1];
    expect(ref).toBeDefined();
    messages.push({
      role: 'user',
      scene_id: a.scene_id,
      seq: 7,
      content: message,
      scene_meta: body.scene_meta,
    });
    proxy.abortAll();
    const signal = new AbortController().signal;
    expect(
      await proxy.workChatSource(connection.endpoint, b.scene_id, ref!, signal),
    ).toBeUndefined();
    expect(await proxy.workChatSource(connection.endpoint, a.scene_id, ref!, signal)).toEqual({
      sceneId: a.scene_id,
      seq: 7,
    });
  });

  it('keeps work sources in metadata and can recover them from clean history', async () => {
    const history: unknown[] = [];
    const proxy = new ChatProxy(
      () => connection,
      async (url, init) => {
        if (String(url).includes('/history')) return Response.json({ messages: history });
        return Response.json(JSON.parse(String(init?.body)));
      },
      a,
    );
    const message = '/work /doc 起草方案';
    const response = await proxy.handle(
      new Request('beings://chat/api/chat/stream', {
        method: 'POST',
        body: JSON.stringify({ message, scene_meta: { guide: composerGuide(message, false) } }),
      }),
    );
    const body = await response.json();
    expect(body.message).toBe(message);
    const ref = body.scene_meta.client_ref;
    expect(body.scene_meta.guide).toContain('事项消息标识 ' + ref);
    history.push({
      role: 'user',
      scene_id: a.scene_id,
      content: message,
      seq: 3,
      scene_meta: { client_ref: ref },
    });
    expect(
      await proxy.workChatSource(
        connection.endpoint,
        a.scene_id,
        ref,
        new AbortController().signal,
      ),
    ).toEqual({ sceneId: a.scene_id, seq: 3 });
  });
});

it('binds Home guides to the current profile and keeps raw message and attachments intact', async () => {
  const { HomeChat } = await import('../../desktop/main/home/chat');
  const { HOME_CHAT_PATH } = await import('../../desktop/shared/home/api');
  let sent;
  const client = {
    sessionVersion: 3,
    async request(_path: string, init: RequestInit) {
      sent = JSON.parse(String(init.body));
      return new Response(null, { status: 202 });
    },
  };
  const home = new HomeChat(
    client as unknown as import('../../desktop/main/home/client').HomeClient,
    () => {},
    () => true,
    () => 'profile-test',
  );
  const request = {
    message: '/ui 规划',
    session_id: 'session',
    attachments: [{ media_type: 'image/png', data: 'YWJj' }],
  };
  const response = await home.handle(
    new Request('beings://chat' + HOME_CHAT_PATH + '/api/chat/stream', {
      method: 'POST',
      headers: { 'X-Home-Session': '3' },
      body: JSON.stringify({
        ...request,
        scene_id: 'forged',
        scene_meta: { client: 'fake', guide: 'guide', token: 'fake' },
      }),
    }),
  );
  expect(response.status).toBe(202);
  expect(sent).toEqual({
    ...request,
    scene_id: 'being-home-profile-test',
    scene_meta: { client: 'being-home/0.1.0', scene_label: 'Being Home', guide: 'guide' },
  });
});
