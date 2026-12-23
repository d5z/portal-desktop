import { once } from 'node:events';
import { Duplex } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { ComputerPreview } from '../../desktop/main/computer/preview';
import { PreviewPipe } from '../../desktop/main/computer/preview-pipe';
import { nativePreviewFailures } from '../../desktop/shared/host/portal';

function setup() {
  const writes: unknown[] = [];
  const pipe = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      writes.push(JSON.parse(chunk.toString()));
      done();
    },
  });
  const preview = new PreviewPipe(pipe);
  return { pipe, preview, writes };
}

it('keeps partial and late frames isolated when switching windows on the same Portal pipe', () => {
  const { pipe, preview, writes } = setup();
  const oldFrame = vi.fn();
  const ended = vi.fn();
  const first = preview.watch(20, 100, oldFrame, ended)!;
  pipe.emit('data', '{"id":1,"data":"/9j/');
  first.stop();
  const frame = vi.fn();
  const next = preview.watch(21, 102, frame, ended)!;
  first.stop();
  first.reveal();
  next.reveal();
  pipe.emit('data', 'AA=="}\n{"id":1}\n{"id":2,"data":"/9j/');
  pipe.emit('data', 'AQ=="}\n{"id":2}\n');
  next.stop();
  next.reveal();
  expect(writes).toEqual([
    { id: 1, pid: 20, windowId: 100 },
    { id: 1 },
    { id: 2, pid: 21, windowId: 102 },
    { id: 2, reveal: true },
  ]);
  expect(oldFrame).not.toHaveBeenCalled();
  expect(frame).toHaveBeenCalledExactlyOnceWith('/9j/AQ==');
  expect(ended).toHaveBeenCalledOnce();
  pipe.destroy();
});

it('distinguishes a user stopping macOS screen sharing from a lost stream', () => {
  const { pipe, preview } = setup();
  const ended = vi.fn();
  preview.watch(20, 100, vi.fn(), ended);
  pipe.emit('data', '{"id":1,"userStopped":true}\n');
  expect(ended).toHaveBeenCalledExactlyOnceWith(true);
  pipe.destroy();
});

function sharing() {
  const { pipe, preview, writes } = setup();
  const log = vi.fn();
  const publish = vi.fn<ConstructorParameters<typeof ComputerPreview>[0]>();
  const watch = vi.fn(preview.watch.bind(preview));
  const session = new ComputerPreview(publish, watch, log);
  const owner = { endpoint: 'private', generation: 1, sceneId: 'private', taskId: 'private' };
  const show = (target = { app: { pid: 20, name: 'Fixture' }, window: { id: 100 } }) => {
    session.show(owner, target, { mimeType: 'image/jpeg', data: 'private' });
    const id = publish.mock.lastCall![0]?.id;
    session.control(id, 'watch');
    return id;
  };
  const send = (fields: object) => pipe.emit('data', JSON.stringify({ id: 1, ...fields }) + '\n');
  return { session, pipe, publish, writes, log, show, send, watch };
}

it('clears paused frames and markers, resumes in place and logs transitions without window data', () => {
  const { session, pipe, publish, writes, log, show, send } = sharing();
  const id = show();
  const pointer = { x: 0.5, y: 0.1, seq: 1, kind: 'move' };
  send({ data: '/9j/AA==' });
  send({ data: '/9j/AQ==' });
  send({ pointer });
  expect(publish.mock.lastCall![0]?.pointer).toEqual(pointer);
  send({ paused: true });
  send({ paused: true });
  send({ pointer });
  expect(session.watchingTurn).toBe(true);
  expect(publish.mock.lastCall![0]).toMatchObject({ id, image: '', live: false, paused: true });
  expect(publish.mock.lastCall![0]?.pointer).toBeUndefined();
  session.control(id, 'reveal');
  expect(show()).toBe(id);
  send({ data: '/9j/Ag==' });
  expect(publish.mock.lastCall![0]).toMatchObject({ id, image: 'data:image/jpeg;base64,/9j/Ag==', live: true });
  expect(publish.mock.lastCall![0]?.pointer).toBeUndefined();
  send({ reason: 'window' });
  expect(publish.mock.lastCall![0]).toMatchObject({ id, image: '', live: false, unavailable: true, reason: 'window' });
  expect(session.watchingTurn).toBe(false);
  const elapsedMs = expect.any(Number);
  expect(log.mock.calls).toEqual([
    [{ event: 'first-frame', elapsedMs }],
    [{ event: 'paused', elapsedMs }],
    [{ event: 'resumed', elapsedMs }],
    [{ event: 'failed', elapsedMs, reason: 'window' }],
  ]);
  expect(writes).toEqual([{ id: 1, pid: 20, windowId: 100 }]);
  pipe.destroy();
});

it.each(nativePreviewFailures)('reports %s before the first frame without substituting screenshots', reason => {
  const { pipe, publish, show, send } = sharing();
  const id = show();
  send({ reason });
  send({ data: '/9j/AA==' });
  expect(publish.mock.lastCall![0]).toMatchObject({ id, image: '', live: false, unavailable: true, reason });
  pipe.destroy();
});

it('does not restart after a user stops a paused stream', () => {
  const { session, pipe, publish, writes, show, send } = sharing();
  show();
  send({ paused: true });
  send({ userStopped: true });
  show();
  expect(publish.mock.lastCall![0]).toBeNull();
  expect(session.watchingTurn).toBe(false);
  expect(writes).toHaveLength(1);
  pipe.destroy();
});

it('reports a broken pipe once, then uses a fresh connection for the next window', async () => {
  const { pipe, publish, log, show, send, watch } = sharing();
  const id = show();
  const closed = once(pipe, 'close');
  send({ reason: 'private' });
  await closed;
  expect(show()).toBe(id);
  expect(publish.mock.lastCall![0]).toMatchObject({ image: '', reason: 'transport' });
  expect(log).toHaveBeenCalledExactlyOnceWith({ event: 'failed', reason: 'transport', elapsedMs: expect.any(Number) });
  expect(watch).toHaveBeenCalledOnce();
  const next = setup();
  watch.mockImplementation(next.preview.watch.bind(next.preview));
  const other = show({ app: { pid: 23, name: 'Other' }, window: { id: 101 } });
  expect(other).not.toBe(id);
  next.pipe.emit('data', '{"id":1,"data":"/9j/Ag=="}\n');
  expect(publish.mock.lastCall![0]).toMatchObject({ id: other, appName: 'Other', live: true });
  next.pipe.destroy();
});

it('delivers only normalized pointer markers for the current window without terminating idle streams', () => {
  const { pipe, preview } = setup();
  const frame = vi.fn();
  const ended = vi.fn();
  const mark = vi.fn();
  const pointer = { x: 0.25, y: 0.75, kind: 'click', seq: 1 };
  preview.watch(20, 100, frame, ended, mark)!.stop();
  preview.watch(30, 101, frame, ended, mark);
  pipe.emit('data', JSON.stringify({ id: 1, pointer }) + '\n');
  pipe.emit('data', JSON.stringify({ id: 2, pointer: { ...pointer, text: 'private' } }) + '\n');
  pipe.emit('data', '{"id":2,"data":"/9j/Ag=="}\n');
  expect(mark).toHaveBeenCalledExactlyOnceWith(pointer);
  expect(frame).toHaveBeenCalledExactlyOnceWith('/9j/Ag==');
  expect(ended).not.toHaveBeenCalled();
  pipe.destroy();
});

it.each([
  '{broken}\n',
  '{"id":1,"data":"text"}\n',
  '{"id":1,"paused":false}\n',
  '{"id":1,"paused":true,"data":"/9j/AA=="}\n',
  '{"id":1,"reason":"transport"}\n',
  '{"id":1,"reason":"permission","userStopped":true}\n',
  '{"id":1,"reason":"permission","message":"private"}\n',
  'A'.repeat(180_065),
  ...[{x:-1}, {y:1.01}, {kind:'other'}, {seq:1.1}, {x:'0.7'}].map(invalid =>
    JSON.stringify({id:1, pointer:{x:0, y:0, kind:'move', seq:1, ...invalid}}) + '\n'),
])(
  'closes the preview pipe without publishing a malformed frame %#',
  async (line) => {
    const { pipe, preview } = setup();
    const frame = vi.fn();
    const ended = vi.fn();
    preview.watch(20, 100, frame, ended);
    const closed = once(pipe, 'close');
    pipe.emit('data', line);
    await closed;
    expect(ended).toHaveBeenCalledExactlyOnceWith(false, 'transport');
    expect(frame).not.toHaveBeenCalled();
  },
);
