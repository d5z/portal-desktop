import { expect, it } from 'vitest';
import { RunActivity } from '../../desktop/renderer/chat/models/run-activity';

it('previews incomplete and long reasoning markers without editing the stream', () => {
  const log = new RunActivity();
  const start = 'before [rs1:' + 'a'.repeat(120);
  log.appendReasoning(start);
  const pending = log.snapshot();
  expect(pending[0]).toMatchObject({ text: start, preview: 'before …' });
  log.appendReasoning('] after [rs2:literal]');
  log.finishReasoning();
  expect(log.snapshot()[0]).toMatchObject({
    text: start + '] after [rs2:literal]',
    preview: 'before … after [rs2:literal]',
  });
  expect(pending[0].text).toBe(start);
});

it('keeps published reasoning and tool snapshots stable across continuation and replay', () => {
  const log = new RunActivity();
  expect(log.appendReasoning('开始')).toBe('started');
  const first = log.snapshot();
  expect(log.snapshot()).toBe(first);
  expect(log.appendReasoning('想'.repeat(120))).toBe('continued');
  log.startTool({ id: 'read', name: 'read_file', input: { path: '/tmp/report.txt' } }, 'row');
  expect(first).toEqual([expect.objectContaining({ text: '开始', preview: '开始' })]);
  expect(first[0].done).toBeUndefined();
  const published = log.snapshot();
  expect(published[0]).toMatchObject({ done: true, preview: '开始' + '想'.repeat(97) + '…' });
  expect(published[1]).toMatchObject({ label: '在阅读', arg: 'report.txt' });

  log.reset(published);
  expect(log.startTool({ id: 'read' }, 'duplicate')).toBeUndefined();
  expect(log.snapshot()).toBe(published);
  log.finishTool({ tool_use_id: 'read', content: 'file contents' });
  const finished = log.snapshot();
  expect(finished[0]).toBe(published[0]);
  expect(finished[1]).toMatchObject({ done: true, result: 'file contents' });
  expect(published[1].done).toBeUndefined();
  log.appendReasoning('继续');
  expect(log.snapshot()[1]).toBe(finished[1]);
  log.reset();
  expect(log.length).toBe(0);
  expect(published).toHaveLength(2);
});

it('keeps pending calls over the display limit and evicts completed calls first', () => {
  const log = new RunActivity();
  for (let index = 0; index < 51; index++) {
    log.startTool({ id: String(index), name: 'read_file' }, 'row-' + index);
  }
  log.finishReasoning();
  expect(log.length).toBe(51);
  expect(log.latestTool?.toolCallId).toBe('50');
  expect(log.finishTool({ id: '50', content: 'last' })?.toolCallId).toBe('50');
  expect(log.finishTool({ id: '50', content: 'duplicate' })).toBeUndefined();
  log.finishTool({ id: '1', content: 'second' });
  log.appendReasoning('waiting');
  expect(log.length).toBe(50);
  expect(log.latestTool?.toolCallId).toBe('49');
  log.finishTool({ id: '0', content: 'first' });
  expect(log.snapshot()[0]).toMatchObject({ toolCallId: '0', done: true, result: 'first' });
});
