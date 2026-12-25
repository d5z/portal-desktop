import { expect, it, vi } from 'vitest';
import { WorkModel } from '../../desktop/renderer/work/models/work';

const message = { sceneId: 'source', text: 'Pick for me', guide: 'One request only' };

it('shares one choice across cards, allows retry on failure and clears it on defer', async () => {
  const send = vi.fn(async () => {}).mockRejectedValueOnce(new Error('offline'));
  const work = new WorkModel(send);
  work.configure('one');
  const request = vi.fn(async () => message);
  work.workRequest = request as typeof work.workRequest;
  const card = () => work.choiceProps('task', 'question');
  await expect(card().choose!()).rejects.toThrow('offline');
  expect(card().delegated).toBe(false);
  await Promise.all([card().choose!(), card().choose!()]);
  expect(card().delegated).toBe(true);
  await card().choose!();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('items/task/questions', 'POST', {
    id: 'question',
    action: 'delegate',
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(message.sceneId, message.text, message.guide);
  await work.answerQuestion('task', 'question', 'defer');
  expect(card().delegated).toBe(false);
});

it('discards a choice prepared before switching Beings, even when switching back', async () => {
  const send = vi.fn(async () => {});
  const work = new WorkModel(send);
  work.configure('one');
  work.workRequest = vi.fn(async () => message) as typeof work.workRequest;
  const pending = work.delegateChoice('task', 'question');
  work.configure('two');
  work.configure('one');
  await expect(pending).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  expect(work.workChoiceSent('question')).toBe(false);
});
