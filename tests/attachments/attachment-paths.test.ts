import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { parseConnection } from '../../desktop/main/chat/connection';
import { AttachmentDownloads } from '../../desktop/main/chat/downloads';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { sceneKey } from '../../desktop/main/chat/scene-guide';
import { prepareAttachments } from '../../desktop/renderer/chat/attachments/services/attachments';
import { attachmentContextHeading, fitsInlineGuide, localAttachmentNote, readLocalAttachmentNote } from '../../desktop/shared/chat/guide';

const connection = parseConnection('https://echo.beings.town/alice/?token=fixture');
const scene = { scene_id: 'room', scene_meta: { client: 'test', scene_label: 'Room' } };
const client_ref = 'msg_' + 'a'.repeat(64);
const guide = attachmentContextHeading + '\n附件："稿件.txt"\n云端解析结果';

it('only removes a complete attachment note at the end of a user caption', () => {
  const paths = { 1: '/private/folder/"notes"\n1.xlsx', 2: null };
  const caption = '请只读\n\n第一张表';
  const sent = caption + localAttachmentNote(client_ref, paths);
  expect(readLocalAttachmentNote(sent)).toEqual({ text: caption, ref: client_ref });
  for (const quoted of [
    sent + '\n后续正文',
    sent.slice(0, -1),
    sent.replace(client_ref, 'invalid'),
    sent.replace(JSON.stringify(paths), '{"1":false}'),
    sent.replace(JSON.stringify(paths), '{"1":'),
  ]) expect(readLocalAttachmentNote(quoted)).toBeUndefined();
});

it('checks local-only uploads against the selected room and bytes, including after restart', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'town-source-fallback-'));
  const downloads = () =>
    new AttachmentDownloads(
      root,
      async () => undefined,
      async () => '',
    );
  try {
    const manager = downloads();
    const account = { ...connection, homeAccountId: 'alice' };
    const key = sceneKey(account, scene.scene_id);
    const file = path.join(root, 'Signed copy (1).pdf');
    await writeFile(file, 'original');
    const token = (await manager.registerSource(file, key))!;
    const oldToken = (await manager.registerSource(file))!;
    const local = { localOnly: true, token };
    const signal = new AbortController().signal;
    const paths = (scope: string) => manager.sourcePaths(account.endpoint, scope, [local], signal);
    const otherRoom = sceneKey(account, 'other');
    expect(await paths(otherRoom)).toEqual({ 1: null });
    expect(await paths(sceneKey({ ...account, homeAccountId: 'bob' }, scene.scene_id))).toEqual({
      1: null,
    });
    expect(
      await paths(
        sceneKey({ ...account, endpoint: 'https://echo.beings.town/bob' }, scene.scene_id),
      ),
    ).toEqual({ 1: null });
    const hash = createHash('sha256').update('original').digest('hex');
    await manager.bindSource(token, account.endpoint, 'att_other', hash, otherRoom);
    expect(
      await manager.sourcePaths(account.endpoint, otherRoom, [{ id: 'att_other', token }], signal),
    ).toEqual({});
    expect(
      await manager.sourcePaths(
        account.endpoint,
        key,
        [
          { ...local, token: oldToken },
          { ...local, id: 'att_wrong' },
          { localOnly: true, path: file },
          { token },
        ],
        signal,
      ),
    ).toEqual({ 1: null, 2: null, 3: null });
    expect(await downloads().sourcePaths(account.endpoint, key, [local], signal)).toEqual({
      1: null,
    });
    const blocked = path.join(root, 'attachment-downloads.json.tmp');
    await mkdir(blocked);
    expect(await paths(key)).toEqual({ 1: null });
    await rm(blocked, { recursive: true });
    expect(await paths(key)).toEqual({ 1: file });
    const restored = downloads();
    expect(await restored.sourcePaths(account.endpoint, key, [local], signal)).toEqual({ 1: file });
    await restored.bindSource(token, account.endpoint, 'att_retry', hash, key);
    expect(
      await restored.sourcePaths(account.endpoint, key, [{ id: 'att_retry', token }], signal),
    ).toEqual({ 1: file });
    await writeFile(file, 'modified');
    expect(await restored.sourcePaths(account.endpoint, key, [local], signal)).toEqual({ 1: null });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('forwards only verified paths for local and mixed messages after lost upload confirmation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'town-mixed-fallback-'));
  const downloads = () =>
    new AttachmentDownloads(
      root,
      async () => undefined,
      async () => '',
    );
  try {
    const manager = downloads();
    const key = sceneKey(connection, scene.scene_id);
    const uploaded = path.join(root, 'uploaded.txt');
    const local = path.join(root, 'local.pdf');
    await writeFile(uploaded, 'uploaded');
    await writeFile(local, 'local');
    const uploadedToken = (await manager.registerSource(uploaded, key))!;
    await manager.bindSource(
      uploadedToken,
      connection.endpoint,
      'att_done',
      createHash('sha256').update('uploaded').digest('hex'),
      key,
    );
    const proxy = new ChatProxy(
      () => connection,
      async (_, init) => Response.json(JSON.parse(String(init?.body))),
      scene,
    );
    const restored = downloads();
    proxy.attachmentSources = restored;
    const token = (await restored.registerSource(local, key))!;
    const localRef = 'doc_' + crypto.randomUUID();
    for (const ref of [localRef, client_ref]) {
      const scene_meta = {
        client_ref: ref,
        attachment_sources: [
          { token, localOnly: true },
          ref === localRef
            ? { token: uploadedToken, localOnly: true }
            : { token: uploadedToken, id: 'att_done' },
          { localOnly: true, path: '/untrusted/path' },
        ],
        guide: ref === localRef ? '' : guide,
      };
      const response = await proxy.handle(
        new Request('beings://chat/api/chat/stream', {
          method: 'POST',
          body: JSON.stringify({ message: '查看文件', scene_meta }),
        }),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.scene_meta.client_ref).toBe(ref);
      expect(readLocalAttachmentNote(body.message)).toEqual({ text: '查看文件', ref });
      expect(body.message).toContain(JSON.stringify({ 1: local, 2: uploaded, 3: null }));
      expect(body.scene_meta.guide).toContain(JSON.stringify({ 1: local, 2: uploaded, 3: null }));
      expect(body.scene_meta).not.toHaveProperty('attachment_sources');
      for (const secret of [token, uploadedToken, '/untrusted/path'])
        expect(JSON.stringify(body)).not.toContain(secret);
    }
    const image = { type: 'image', media_type: 'image/png', data: 'YWJj' };
    const mixed = async (source: string) => {
      const response = await proxy.handle(new Request('beings://chat/api/chat/stream', {
        method: 'POST',
        body: JSON.stringify({
          content: [{ type: 'text', text: '对照图片' }, image],
          scene_meta: { client_ref: localRef, attachment_sources: [{ token: source, localOnly: true }] },
        }),
      }));
      return response.json();
    };
    const sent = await mixed(token);
    expect(sent.message).toBeUndefined();
    expect(sent.content[1]).toEqual(image);
    expect(sent.content[0].text).toContain(JSON.stringify({ 2: local }));
    expect(sent.scene_meta.guide).toContain(JSON.stringify({ 2: local }));
    expect(readLocalAttachmentNote(sent.content[0].text)).toEqual({ text: '对照图片', ref: localRef });
    const unverified = await mixed('unverified');
    expect(unverified.content[0].text).toBe('对照图片');
    expect(unverified.scene_meta.guide).toContain('{"2":null}');

    const pair = await proxy.handle(new Request('beings://chat/api/chat/stream', {
      method: 'POST',
      body: JSON.stringify({
        content: [image, image],
        scene_meta: {
          client_ref,
          attachment_sources: [
            { id: 'att_done', token: 'wrong', position: 1 },
            { id: 'att_done', token: uploadedToken, position: 1 },
            { token, localOnly: true },
          ],
        },
      }),
    }));
    const body = await pair.json();
    const paths = JSON.stringify({ 4: uploaded, 5: local });
    expect(body.content.slice(1)).toEqual([image, image]);
    expect(body.content[0].text).toContain(paths);
    expect(body.scene_meta.guide).toContain(paths);
    expect(body.scene_meta).not.toHaveProperty('attachment_sources');
    expect(readLocalAttachmentNote(body.content[0].text)).toEqual({ text: '', ref: client_ref });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('publishes the original path only after its binding is saved and allows retry', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'town-binding-'));
  try {
    const manager = new AttachmentDownloads(
      root,
      async () => undefined,
      async () => '',
    );
    const file = path.join(root, 'notes.txt');
    await writeFile(file, 'notes');
    const token = (await manager.registerSource(file))!;
    const checksum = createHash('sha256').update('notes').digest('hex');
    const bind = () =>
      manager.bindSource(token, connection.endpoint, 'att_notes', checksum, 'room');
    const paths = () =>
      manager.sourcePaths(
        connection.endpoint,
        'room',
        [{ id: 'att_notes', token }],
        new AbortController().signal,
      );
    const blocked = path.join(root, 'attachment-downloads.json.tmp');
    await mkdir(blocked);
    await expect(bind()).rejects.toThrow();
    expect(await paths()).toEqual({});
    await rm(blocked, { recursive: true });
    await bind();
    expect(await paths()).toEqual({ 1: file });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('sends only the verified originals for this upload and room, preserving positions after restart', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'town-original-'));
  const downloads = () =>
    new AttachmentDownloads(
      root,
      async () => undefined,
      async () => '',
    );
  const manager = downloads();
  let active = { ...connection, homeAccountId: 'alice' };
  let room = scene;
  let id = '';
  const proxy = new ChatProxy(
    () => active,
    async (url, init) => {
      const body = String(init?.body);
      if (String(url).includes('/chat/stream')) return Response.json(JSON.parse(body));
      expect(body).not.toContain(root);
      expect(new Headers(init?.headers).has('X-Portal-Attachment-Source')).toBe(false);
      return Response.json(
        String(url).includes('/uploads')
          ? { attachment: { attachment_id: id } }
          : { attachment_id: id, status: 'ready' },
      );
    },
    () => room,
  );
  proxy.attachmentSources = manager;
  const post = async (route: string, body: string, headers: Record<string, string> = {}) => {
    const response = await proxy.handle(
      new Request('beings://chat/api/' + route, {
        method: 'POST',
        headers: {
          'X-Portal-Being-Endpoint': active.endpoint,
          'X-Portal-Scene-Id': room.scene_id,
          ...headers,
        },
        body,
      }),
    );
    expect(response.status).toBe(200);
    return response.json();
  };
  const upload = async (name: string) => {
    const folder = path.join(root, name);
    await mkdir(folder);
    const file = path.join(folder, '稿件.txt');
    await writeFile(file, name);
    const token = await manager.registerSource(file);
    id = 'att_' + name;
    await post('attachments?filename=' + encodeURIComponent('稿件.txt'), name, {
      'X-Portal-Attachment-Source': token!,
      'Idempotency-Key': id,
    });
    return { file, ref: { id, token } };
  };
  try {
    const first = await upload('one');
    const second = await upload('two');
    proxy.attachmentSources = downloads();
    const send = (text: string) =>
      post(
        'chat/stream',
        JSON.stringify({
          message: '修改第二份稿件',
          scene_meta: {
            client_ref,
            guide: text,
            attachment_sources: [
              { id: 'clipboard' },
              second.ref,
              first.ref,
              { ...first.ref, token: second.ref.token },
            ],
          },
        }),
      );
    const body = await send(guide);
    expect(readLocalAttachmentNote(body.message)).toEqual({ text: '修改第二份稿件', ref: client_ref });
    expect(body.message).toContain(JSON.stringify({ 2: second.file, 3: first.file }));
    expect(body.message).not.toContain('云端解析结果');
    expect(body.scene_meta.client_ref).toBe(client_ref);
    expect(body.scene_meta.guide).toContain(JSON.stringify({ 2: second.file, 3: first.file }));
    expect(body.scene_meta.guide).toContain(guide);
    expect(body.scene_meta).not.toHaveProperty('attachment_sources');
    expect(JSON.stringify(body)).not.toContain(first.ref.token);

    let stallFirst = false;
    const sendParsed = async (secondSucceeds: boolean) => {
      const files = [first, second].map(({ ref }) => ({
        name: '稿件.txt',
        type: 'text/plain',
        size: 3,
        base64: '',
        uploadKey: ref.id,
        attachmentId: ref.id,
        sourceToken: ref.token!,
        jobId: 'job_' + ref.id,
      }));
      const context = await prepareAttachments({
        files,
        key: 'retry',
        text: '请修改',
        sceneId: room.scene_id,
        transfer: { messageId: client_ref },
        signal: new AbortController().signal,
        save: async () => {},
        show: () => {},
        request: async (route) => {
          if (route.includes('/media-jobs/')) {
            const job_id = route.split('/').at(-1)!;
            const attachment_id = job_id.slice(4);
            const success = secondSucceeds && attachment_id === second.ref.id;
            return Response.json({
              job_id,
              attachment_id,
              status: success ? 'succeeded' : stallFirst ? 'running' : 'failed',
              result_id: 'result',
              error_code: 'PRIVATE_FAILURE',
            });
          }
          if (route.includes('/parsed')) {
            expect(route).toContain(second.ref.id);
            return Response.json({
              attachment_id: second.ref.id,
              parse_result_id: 'result',
              complete: true,
              total_segments: 1,
              segments: [{ text: '第二份正文' }],
            });
          }
          return Response.json({
            version: 1,
            message_id: client_ref,
            channel: 'portal',
            scene_id: room.scene_id,
            created_at: 1,
            delivery_status: 'pending',
            parts: [],
          });
        },
      });
      const sent = await post(
        'chat/stream',
        JSON.stringify({ message: '请修改', scene_meta: context }),
      );
      expect(readLocalAttachmentNote(sent.message)).toEqual({ text: '请修改', ref: client_ref });
      expect(sent.message).toContain(JSON.stringify({ 1: first.file, 2: second.file }));
      expect(sent.message).not.toContain('第二份正文');
      expect(sent.scene_meta.client_ref).toBe(client_ref);
      expect(sent.scene_meta.guide).toContain(JSON.stringify({ 1: first.file, 2: second.file }));
      expect(JSON.stringify(sent)).not.toContain('PRIVATE_FAILURE');
      return sent.scene_meta.guide;
    };
    const mixed = await sendParsed(true);
    expect(mixed).toContain('第 2 个附件');
    expect(mixed).toContain('第二份正文');
    const localOnly = await sendParsed(false);
    expect(localOnly).not.toContain(attachmentContextHeading);
    expect(localOnly).not.toContain('第二份正文');

    vi.useFakeTimers();
    try {
      stallFirst = true;
      const pending = sendParsed(true);
      await vi.advanceTimersByTimeAsync(180_000);
      stallFirst = false;
      await vi.advanceTimersByTimeAsync(1500);
      expect(await pending).toBe(mixed);
    } finally {
      vi.useRealTimers();
    }
    await writeFile(first.file, 'edited');
    const long = guide.repeat(100);
    const paged = (await send(long)).scene_meta.guide;
    expect(paged).toContain(JSON.stringify({ 2: second.file }));
    expect(paged).not.toContain(JSON.stringify(first.file));
    const page = /"id":"([^"]+)"/.exec(paged)![1];
    expect(JSON.parse(proxy.sceneContext(active.endpoint, room.scene_id, page)).text).toBe(long);

    room = { ...scene, scene_id: 'other' };
    expect((await send(guide)).scene_meta.guide).toBe(guide);
    room = scene;
    active = { ...active, homeAccountId: 'bob' };
    expect((await send(guide)).scene_meta.guide).toBe(guide);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('pages oversized path lists intact before the parsed text', async () => {
  const proxy = new ChatProxy(
    () => connection,
    async (_, init) => Response.json(JSON.parse(String(init?.body))),
    scene,
  );
  const paths = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [
      i + 1,
      '/Users/local/Documents/目录 ' + i + '/年度报告.pdf',
    ]),
  );
  proxy.attachmentSources = { bindSource: async () => {}, sourcePaths: async () => paths };
  const response = await proxy.handle(
    new Request('beings://chat/api/chat/stream', {
      method: 'POST',
      body: JSON.stringify({ message: '', scene_meta: { client_ref, guide } }),
    }),
  );
  const meta = (await response.json()).scene_meta;
  expect(fitsInlineGuide(meta.guide)).toBe(true);
  expect(meta.guide).toContain('附件本地原件路径');
  const id = /"id":"([^"]+)"/.exec(meta.guide)![1];
  const page = JSON.parse(proxy.sceneContext(connection.endpoint, scene.scene_id, id));
  expect(page.text).toContain(JSON.stringify(paths));
  expect(page.text.endsWith(guide)).toBe(true);
});

it('budgets the Portal preamble together with inline paths and parser text', async () => {
  const proxy = new ChatProxy(
    () => connection,
    async (_, init) => Response.json(JSON.parse(String(init?.body))),
    scene,
    undefined,
    true,
  );
  const file = '/Users/local/Documents/稿件.txt';
  proxy.attachmentSources = { bindSource: async () => {}, sourcePaths: async () => ({ 1: file }) };
  const text = guide.padEnd(760, '字');
  const response = await proxy.handle(
    new Request('beings://chat/api/chat/stream', {
      method: 'POST',
      body: JSON.stringify({ message: '修改原件', scene_meta: { client_ref, guide: text } }),
    }),
  );
  const meta = (await response.json()).scene_meta;
  expect(fitsInlineGuide(meta.guide)).toBe(true);
  expect(meta.guide).toContain('Portal');
  expect(meta.guide).toContain(file);
  const id = /"id":"([^"]+)"/.exec(meta.guide)![1];
  expect(JSON.parse(proxy.sceneContext(connection.endpoint, scene.scene_id, id)).text).toBe(text);
});

it('releases removed draft originals but keeps queued sources across restarts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'town-draft-sources-'));
  const downloads = () => new AttachmentDownloads(root, async () => undefined, async () => '');
  const scope = sceneKey(connection, scene.scene_id);
  const proxy = new ChatProxy(() => connection, vi.fn());
  const manager = downloads();
  const change = async (action: string, tokens: string[]) => {
    const request = new Request('beings://chat/api/local-downloads?action=' + action, {
      method: 'POST', body: JSON.stringify(tokens),
    });
    expect((await manager.handle(request, proxy)).status).toBe(204);
  };
  try {
    const file = path.join(root, 'draft.txt');
    await writeFile(file, 'original');
    const removed = (await manager.registerSource(file, scope))!;
    const queued = (await manager.registerSource(file, scope))!;
    const paths = () => downloads().sourcePaths(connection.endpoint, scope,
      [removed, queued].map(token => ({ token, localOnly: true })), new AbortController().signal);
    await change('draft-sources', [removed, queued]);
    expect(await paths()).toEqual({ 1: file, 2: file });
    await change('queue-sources', [queued]);
    await change('discard-draft-sources', [removed, queued]);
    expect(await paths()).toEqual({ 1: null, 2: file });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
