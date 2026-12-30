import { expect, it, vi } from 'vitest';
import {
  documentHash,
  syncDocument,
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
