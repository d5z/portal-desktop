import { expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentRecovery } from '../../desktop/renderer/chat/components/document-recovery';
import { HistoryCache } from '../../desktop/renderer/chat/history/history-cache';
import {
  documentHash,
  syncDocument,
  type DocumentSync,
} from '../../desktop/renderer/chat/attachments/services/document-sync';

const files = ['a', 'b'].map((key) => ({
  name: key + '.txt',
  type: 'text/plain',
  size: 3,
  uploadKey: key,
  attachmentId: 'att_' + key,
}));
const sync = { files, key: 'original-key', text: 'caption' };
const view = {
  version: 1,
  message_id: 'msg_' + 'a'.repeat(64),
  channel: 'portal',
  scene_id: 'room',
  created_at: 100,
  delivery_status: 'pending',
  parts: [
    { type: 'text', text: 'caption' },
    ...files.map((file) => ({
      type: 'attachment',
      attachment_id: file.attachmentId,
      name: file.name,
      mime: file.type,
      size: file.size,
      parse_status: 'pending',
    })),
  ],
};
it('verifies the entire batch without replaying a chat or creating a duplicate', async () => {
  const request = vi.fn(async () =>
    Response.json({ messages: [{ ...view, scene_id: 'other' }, view] }),
  );
  const result = await syncDocument(request, 'room', sync, 1);
  expect(result.files.map((file) => file.syncedId)).toEqual([view.message_id, view.message_id]);
  expect(request).toHaveBeenCalledTimes(1);
});
it('uses the original key only after ruling out unrelated room, caption and order', async () => {
  const calls: string[] = [];
  await syncDocument(
    async (path, init) => {
      calls.push(path);
      if (!init?.method)
        return Response.json({
          messages: [
            { ...view, scene_id: 'other' },
            { ...view, parts: view.parts.slice(1) },
            { ...view, parts: [...view.parts].reverse() },
          ],
        });
      expect(new Headers(init.headers).get('Idempotency-Key')).toBe(sync.key);
      expect(JSON.parse(String(init.body)).attachment_ids).toEqual(['att_a', 'att_b']);
      return Response.json(view);
    },
    'room',
    sync,
    0,
  );
  expect(calls).toEqual(['/api/attachment-messages?limit=100', '/api/attachment-messages']);
});
it('stops when verification fails', async () => {
  const request = vi.fn(async () => Response.json({}, { status: 503 }));
  await expect(syncDocument(request, 'room', sync, 0)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
it('rejects a different original even with the same name and size', async () => {
  const request = vi.fn();
  const local = {
    ...files[0],
    attachmentId: undefined,
    recoveryHash: await documentHash(new Blob(['abc'])),
  };
  await expect(
    syncDocument(request, 'room', { ...sync, files: [local] }, 0, new File(['xyz'], local.name)),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { scene_id: 'other' },
  { channel: 'other' },
  { parts: [{ type: 'text', text: 'different' }, ...view.parts.slice(1)] },
  { parts: [...view.parts].reverse() },
  { delivery_status: 'cancelled' },
])('rejects a mismatched record returned by create (%#)', async (changes) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ messages: [] }))
    .mockResolvedValueOnce(Response.json({ ...view, ...changes }));
  await expect(syncDocument(request, 'room', sync, 0)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});

it('resumes a separate upload after a lost creation response without resending any bytes or chat', async () => {
  const original = new File(['abc'], 'c.txt', { type: 'text/plain' });
  const local = {
    name: original.name,
    size: original.size,
    type: original.type,
    uploadKey: 'c',
    recoveryHash: await documentHash(original),
  };
  const initial = { ...sync, files: [files[0], local, files[1]] };
  let saved!: DocumentSync;
  const events: string[] = [];
  await expect(
    syncDocument(
      async (path, init) => {
        events.push(path);
        if (!init?.method) return Response.json({ messages: [] });
        expect(new Headers(init.headers).get('Idempotency-Key')).toBe('c');
        if (path.startsWith('/api/attachments?')) {
          expect(init.body).toBe(original);
          return Response.json({ attachment_id: 'att_c', status: 'ready' });
        }
        expect(JSON.parse(String(init.body))).toEqual({
          scene_id: 'room',
          text: '',
          attachment_ids: ['att_c'],
        });
        throw new TypeError('offline');
      },
      'room',
      initial,
      1,
      original,
      async (next) => {
        events.push('checkpoint');
        saved = structuredClone(next);
      },
    ),
  ).rejects.toThrow('offline');
  expect(events).toEqual([
    '/api/attachments?filename=c.txt',
    'checkpoint',
    '/api/attachment-messages?limit=100',
    '/api/attachment-messages',
  ]);
  expect(local).not.toHaveProperty('uploadedId');
  expect(saved.files[1]).toEqual({ ...local, uploadedId: 'att_c' });
  const repaired = {
    ...view,
    message_id: 'msg_' + 'c'.repeat(64),
    parts: [{ ...view.parts[1], attachment_id: 'att_c', name: 'c.txt' }],
  };
  const list = vi.fn(async () => Response.json({ messages: [view, repaired] }));
  const separate = await syncDocument(list, 'room', saved, 1);
  expect(separate.files.map((file) => file.syncedId)).toEqual([
    undefined,
    repaired.message_id,
    undefined,
  ]);
  const batch = await syncDocument(list, 'room', separate, 2);
  expect(batch.files.map((file) => file.syncedId)).toEqual([
    view.message_id,
    repaired.message_id,
    view.message_id,
  ]);
  expect(list.mock.calls).toEqual([
    ['/api/attachment-messages?limit=100', undefined],
    ['/api/attachment-messages?limit=100', undefined],
  ]);
});

it('stops before the record request if the upload checkpoint could not be saved', async () => {
  const original = new File(['abc'], 'a.txt');
  const local = {
    ...files[0],
    attachmentId: undefined,
    recoveryHash: await documentHash(original),
  };
  const request = vi.fn(async () => Response.json({ attachment_id: 'att_a', status: 'ready' }));
  await expect(
    syncDocument(request, 'room', { ...sync, files: [local] }, 0, original, async () => {
      throw new Error('storage error');
    }),
  ).rejects.toThrow('storage error');
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  ['preparing', '申请上传地址失败'],
  ['uploading', '上传至对象存储失败'],
  ['confirming', '上传结果未确认'],
])(
  'identifies the failed upload stage %s and offers a separate upload',
  (uploadStage, expected) => {
    const file = { ...files[0], attachmentId: undefined, uploadStage, recoveryHash: 'hash' };
    const html = renderToStaticMarkup(
      createElement(DocumentRecovery, {
        names: [file.name],
        sync: { ...sync, files: [file] },
        scene: 'room',
        reference: 'doc_1',
        endpoint: 'fixture',
      }),
    );
    expect(html).toContain(expected + '，仅本机可用。');
    expect(html).toContain('选择原件单独补传');
  },
);

it.each(['unknown', 'failed'] as const)(
  'keeps %s text delivery visible after confirming only the attachment',
  (delivery) => {
    const file = { ...files[0], syncedId: view.message_id };
    const html = renderToStaticMarkup(
      createElement(DocumentRecovery, {
        names: [file.name],
        sync: { ...sync, files: [file] },
        scene: 'room',
        reference: 'doc_1',
        endpoint: 'fixture',
        delivery,
      }),
    );
    expect(html).toContain(
      '已确认远端附件记录，' + (delivery === 'failed' ? '正文未送达。' : '正文送达未确认。'),
    );
    expect(html).not.toContain('<button');
  },
);

it('restores an uploaded file from cache and leaves name-only previews read-only', () => {
  const cache = new HistoryCache('fixture', 'epoch');
  const names = ['a.txt'];
  const file = { ...files[0], attachmentId: undefined, recoveryHash: 'hash' };
  const props = { names, scene: 'room', reference: 'doc_1', endpoint: 'fixture', cache };
  const original = { ...sync, files: [file] };
  const render = (sync?: DocumentSync) =>
    renderToStaticMarkup(createElement(DocumentRecovery, { ...props, sync }));
  const peek = vi.spyOn(cache, 'peekPreviews').mockReturnValue({ images: [], localNames: names });
  expect(render()).not.toContain('<button');
  expect(render(original)).toContain('选择原件单独补传');
  peek.mockReturnValue({
    images: [],
    localNames: names,
    documentSync: { ...sync, files: [{ ...file, uploadedId: 'att_a' }] },
  });
  expect(render(original)).toContain('核实并恢复');
  expect(render(original)).not.toContain('选择原件单独补传');
  expect(render({ ...original, key: 'other' })).toContain('选择原件单独补传');
});
