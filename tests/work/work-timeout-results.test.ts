import { readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDeliveryFixture } from './delivery-fixture';

it.each(['before writing', 'cover only', 'complete'])(
  'collects a document revision — %s',
  async (stage) => {
    const f = await createDeliveryFixture();
    const original = path.join(f.project, '原件.md');
    const pages = '封面\n第二页\n第三页';
    const cover = pages.replace('封面', '新封面');
    const complete = cover.replace('第二页', '整理后的第二页');
    await writeFile(original, pages);
    const item = await f.make('修改封面并整理第二页，保留原件');
    const base = 'work/items/' + item.id;
    const { task_id } = await f.run(item);
    const directory = (await f.get(item)).activeRun!.deliveryDirectory!;
    const source = path.join(directory, '修订稿.md');
    const before = stage === 'before writing';
    const done = stage === 'complete';
    if (!before) await writeFile(source, done ? complete : cover);
    if (done) {
      await f.finish('封面和第二页已完成。[修订稿](<' + source + '>)');
    } else {
      if (process.platform !== 'win32') await symlink(original, path.join(directory, '引用.md'));
      await writeFile(path.join(directory, '~$修订稿.md'), 'lock');
      await writeFile(path.join(directory, '空文件.md'), '');
      const at = Date.now();
      Object.assign(f.tasks[0], { endedAt: at, status: 'timeout', error: '执行超时' });
      f.details.set(task_id, {
        taskId: task_id,
        steps: [
          {
            at,
            kind: 'tool-result',
            name: before ? 'portal_file_read' : 'portal_exec',
            output: 'private tool output',
          },
          {
            at,
            kind: 'message',
            output: before ? '已读取[原件](原件.md)，尚未写入。' : '封面已修改，第二页尚未整理。',
          },
          {
            at,
            kind: 'tool-result',
            name: 'failed_edit',
            failed: true,
            output: 'private tool error',
          },
        ],
      });
      await f.network.collectResults();
    }
    await f.reopen().collectResults();
    const task = await f.api(base + '?view=summary');
    const detail = await f.api('work/results/' + task_id + '?view=detail');
    const files = detail.entries.filter((entry: { field: string }) => entry.field === 'file');
    const list = await f.api(base + '/results?view=summary');
    expect(task.stage).toBe(done ? 'review' : 'blocked');
    expect(task.delivery.status).toBe(done ? 'available' : 'none');
    expect(task.latest_run.status).toBe(done ? 'done' : 'timeout');
    expect((await f.api('work/results?view=summary')).entries).toEqual(list.entries);
    expect(files.map((file: { name: string }) => file.name)).toEqual(before ? [] : ['修订稿.md']);
    expect(list.entries).toHaveLength(before ? 0 : 1);
    if (!done) {
      expect(task.attention.reason).toContain(before ? '未找到' : '未完成');
      expect(task.attention.reason).toContain(before ? '已读取' : '封面已修改，第二页尚未整理');
      expect(task.attention.reason).toContain(before ? 'portal_file_read' : 'portal_exec');
      expect(task.attention.reason).not.toContain('private tool');
      expect((await f.get(item)).executions![0].deliveryVersion).toBeUndefined();
      expect(
        (await f.request(base + '/acceptance', { resultId: task_id, expectedVersion: 1 })).status,
      ).toBe(409);
    }
    if (!before) {
      expect(list.entries[0]).toMatchObject(
        done ? { status: 'done', version: 1 } : { status: 'timeout', partial: true },
      );
      const snapshot = await f.api('work/results/' + task_id + '/files/0');
      expect(await readFile(snapshot.path, 'utf8')).toBe(done ? complete : cover);
      if (!done) {
        expect(task.attention.reason).toContain('修订稿.md');
        for (const stage of ['review', 'done'])
          expect((await f.request(base, { stage }, 'PATCH')).status).toBe(409);
        expect((await f.request(base + '/file-copy', { resultId: task_id, source })).ok).toBe(
          false,
        );
        await rm(source);
        await f.api('subagent/tasks/' + task_id + '/messages', {
          message: '保留封面，继续整理第二页',
        });
        expect(f.tasks).toHaveLength(2);
        expect(f.tasks[1].brief).toContain(snapshot.path);
        const next = (await f.get(item)).activeRun!.deliveryDirectory!;
        expect(next).not.toBe(directory);
        const finished = path.join(next, '修订稿.md');
        await writeFile(
          finished,
          (await readFile(snapshot.path, 'utf8')).replace('第二页', '整理后的第二页'),
        );
        await f.finish('[修订稿](<' + finished + '>)');
        expect(await readFile(snapshot.path, 'utf8')).toBe(cover);
        const latest = (await f.get(item)).executions!.at(-1)!;
        expect(latest.deliveryVersion).toBe(1);
        expect(
          (
            await f.request(base + '/file-diff', {
              resultId: latest.resultId,
              source: finished,
              from: task_id,
            })
          ).status,
        ).toBe(404);
      }
      await f.accept(item);
      expect((await f.get(item)).stage).toBe('done');
    }
    expect(await readFile(original, 'utf8')).toBe(pages);
  },
);

it('reports an unavailable output folder without guessing from the project or a progress link', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('核对超时前的副本');
  const { task_id } = await f.run(item);
  const directory = (await f.get(item)).activeRun!.deliveryDirectory!;
  await writeFile(path.join(f.project, '原稿.md'), 'original');
  await rm(directory, { recursive: true });
  if (process.platform !== 'win32') await symlink(f.project, directory);
  Object.assign(f.tasks[0], {
    endedAt: Date.now(),
    status: 'timeout',
    resultPreview: '正在读取 [原稿](原稿.md)',
  });
  await f.network.collectResults();
  const summary = await f.api('work/items/' + item.id + '?view=summary');
  expect(summary.attention.reason).toContain('无法核对');
  expect(summary.attention.reason).toContain('正在读取');
  expect(summary.attention.reason).not.toContain('未找到');
  expect((await f.api('work/results?view=summary')).entries).toEqual([]);
  expect((await f.request('work/results/' + task_id + '/files/0')).ok).toBe(false);
});

it('fills in missing activity after restart without replacing the snapshot or reopening the blocker', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('恢复超时进度');
  const { task_id } = await f.run(item);
  const source = path.join((await f.get(item)).activeRun!.deliveryDirectory!, '草稿.md');
  await writeFile(source, '超时前');
  const at = Date.now();
  Object.assign(f.tasks[0], { status: 'timeout', endedAt: at });
  f.network.readDetails = async () => {
    throw new Error('log temporarily unavailable');
  };
  await f.network.collectResults();
  const [issue] = await f.api('work/blockers');
  expect(issue.reason).toContain('草稿.md');
  expect(issue.reason).not.toContain('未记录到成功');
  const snapshot = await f.api('work/results/' + task_id + '/files/0');
  await writeFile(source, '超时后');
  f.details.set(task_id, {
    taskId: task_id,
    steps: [
      { at, kind: 'tool-result', name: 'portal_file_write' },
      { at, kind: 'message', output: '已保存封面' },
    ],
  });
  const reopened = f.reopen();
  const changes: boolean[] = [];
  reopened.onBlockersChanged = (_, added) => changes.push(added);
  await reopened.collectResults();
  await reopened.collectResults();
  expect(changes).toEqual([false]);
  const [updated] = await f.api('work/blockers');
  expect(updated.id).toBe(issue.id);
  expect(updated.reason).toMatch(/草稿.md[\s\S]*portal_file_write[\s\S]*已保存封面/);
  const result = (await f.api('work/results')).entries[0];
  expect(result.summary).toBe(updated.reason);
  expect((await f.get(item)).executions).toHaveLength(1);
  expect(await f.api('work/results/' + task_id + '/files/0')).toEqual(snapshot);
  expect(await readFile(snapshot.path, 'utf8')).toBe('超时前');
});

it('accepts an empty activity log once and keeps a dismissed blocker closed', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('核对空日志');
  const { task_id } = await f.run(item);
  Object.assign(f.tasks[0], { status: 'timeout', endedAt: Date.now() });
  await f.network.collectResults();
  const [issue] = await f.api('work/blockers');
  await f.api('work/blockers', { id: issue.id, action: 'ignore' });
  f.details.set(task_id, { taskId: task_id, steps: [] });
  const reopened = f.reopen();
  const read = vi.spyOn(reopened, 'readDetails');
  await reopened.collectResults();
  await reopened.collectResults();
  expect(read).toHaveBeenCalledTimes(1);
  expect(await f.api('work/blockers')).toEqual([]);
  expect((await f.api('work/results')).entries[0].summary).toContain('未记录到成功的工具调用');
});

it('recovers a size rejection after a missing detail and requires a follow-up before resuming', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('核对导览');
  const { task_id } = await f.run(item);
  const at = Date.now();
  Object.assign(f.tasks[0], {
    status: 'failed',
    endedAt: at,
    requestTooLarge: true,
    error: 'HTTP 413',
  });
  await f.network.collectResults();
  const [issue] = await f.api('work/blockers');
  expect(issue.sizeFailure).toBe('model');
  f.details.set(task_id, {
    taskId: task_id,
    steps: [{ at, kind: 'tool', name: 'portal_file_read' }],
  });
  const reopened = f.reopen();
  const changed = vi.fn();
  reopened.onBlockersChanged = changed;
  await reopened.collectResults();
  expect(changed).toHaveBeenCalledExactlyOnceWith(expect.any(String), false);
  expect(await f.api('work/blockers')).toMatchObject([{ id: issue.id, sizeFailure: 'afterRead' }]);
  expect((await f.api('work/results')).entries[0].sizeFailure).toBe('afterRead');
  const retry = { id: issue.id, action: 'retry' };
  expect((await f.request('work/blockers', { ...retry, note: '  ' })).status).toBe(400);
  expect((await f.request('subagent/tasks/' + task_id + '/retry', {})).status).toBe(409);
  expect(
    (await f.request('subagent/tasks/' + task_id + '/messages', { message: '  ' })).status,
  ).toBe(400);
  expect(f.tasks).toHaveLength(1);
  await f.api('work/blockers', { ...retry, note: '只读第一行' });
  expect(f.tasks).toHaveLength(2);
  expect(f.tasks[1]).toMatchObject({
    parentTaskId: task_id,
    brief: expect.stringContaining('只读第一行'),
  });
  expect(await f.api('work/blockers')).toEqual([]);
});
