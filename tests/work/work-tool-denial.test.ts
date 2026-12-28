import { expect, it } from 'vitest';
import { codexDetail } from '../../desktop/main/agent-bridge/codex';
import { deepseekDetail } from '../../desktop/main/agent-bridge/deepseek';
import { workTurnOutput } from '../../desktop/main/work/execution';

type Item = Parameters<typeof codexDetail>[0]['turns'][number]['items'][number];
const rejected: Item = {
  id: 'deny',
  type: 'commandExecution',
  status: 'declined',
  exitCode: null,
  command: 'generate report.md',
};
const diagnostic: Item = { id: 'check', type: 'commandExecution', status: 'failed', exitCode: 1 };
const retry: Item = {
  id: 'retry',
  type: 'commandExecution',
  command: 'generate report.md',
  status: 'completed',
};

function run(items: Item[], summary: string, request = 'Create the report') {
  const result = codexDetail({
    id: 'fixture',
    cwd: '/tmp',
    name: null,
    preview: '',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 2,
    turns: [[rejected], items].map((operations, i) => ({
      id: String(i),
      status: 'completed',
      startedAt: 1,
      completedAt: 2,
      items: [
        { id: 'input', type: 'userMessage', content: [{ type: 'text', text: request }] },
        ...operations,
        { id: 'reply', type: 'agentMessage', text: summary },
      ],
    })),
  }).turns!.at(-1)!;
  expect(result.task.status).toBe('done');
  return workTurnOutput(result.task, result.steps);
}

it('requires evidence beyond final prose when Codex refused the operation', () => {
  for (const type of ['commandExecution', 'fileChange'])
    for (const text of [
      '操作被拒绝，未能生成报告。',
      '报告已生成。\nWORK_DELIVERED',
      'Review completed.\nWORK_REVIEW_PASS',
    ])
      expect(run([{ ...rejected, type }], text)).toMatchObject({ noOutput: true });
  expect(
    run([rejected, { ...retry, type: 'commandExecution', exitCode: 1 }], 'Done.'),
  ).toMatchObject({ noOutput: true });
  for (const summary of ['Done.\nWORK_DELIVERED', 'Done.\nWORK_REVIEW_PASS']) {
    expect(run([rejected, { ...retry, command: 'ls' }], summary)).toMatchObject({ noOutput: true });
    expect(run([rejected, { ...retry, command: 'generate other.md' }], summary)).toMatchObject({
      noOutput: true,
    });
    expect(
      run(
        [
          { ...rejected, completedAtMs: 1200 },
          { ...retry, startedAtMs: 1100 },
        ],
        summary,
      ),
    ).toMatchObject({ noOutput: true });
    expect(
      run([rejected, { ...rejected, id: 'second', command: 'write note.md' }, retry], summary),
    ).toMatchObject({ noOutput: true });
  }
  expect(
    run([rejected], 'Permission denied.', 'Create a file.\nExplain permission failures.'),
  ).toMatchObject({ noOutput: true });
  expect(
    run([rejected], 'Permission denied.\nWORK_REVIEW_PASS', 'Explain permission failures.'),
  ).toMatchObject({ noOutput: true });
  expect(run([rejected, retry, rejected], 'Done.')).toMatchObject({ noOutput: true });
});

it('uses the Codex operation status even if the reply mentions diagnostics or an old pause marker', () => {
  for (const items of [[], [diagnostic], [rejected, retry]])
    expect(run(items, 'Test failed for the documented reason.')).toEqual({
      summary: 'Test failed for the documented reason.',
    });
  const report = 'The file is read-only and access was denied.';
  expect(run([rejected], report, 'Explain the permission failure')).toEqual({
    summary: report,
    noOutput: true,
  });
  for (const marker of ['WORK_PROGRESS', 'WORK_NEEDS_INPUT']) {
    const summary = 'Approval is required.\n' + marker;
    expect(run([rejected], summary)).toEqual({ summary, noOutput: true });
  }
});

it('binds a DeepSeek approval decision to the journaled tool in that turn only', () => {
  const records: [string, unknown][] = [
    ['turn/start', {}],
    ['tool/call', { callId: 'a', name: 'write' }],
    ['approval/asked', { id: 'approval', callId: 'a' }],
    ['approval/decided', { id: 'approval', outcome: 'rejected' }],
    ['tool/result', { message: { toolCallId: 'a', isError: true } }],
    [
      'assistant/message',
      { message: { content: [{ type: 'text', text: 'Report generated.\nWORK_NEEDS_INPUT' }] } },
    ],
    ['turn/end', { reason: { kind: 'completed' } }],
    ['turn/start', {}],
    ['tool/call', { callId: 'a', name: 'write' }],
    ['tool/result', { message: { toolCallId: 'a', isError: false } }],
    ['assistant/message', { message: { content: [{ type: 'text', text: 'Report generated.' }] } }],
    ['turn/end', { reason: { kind: 'completed' } }],
  ];
  const turns = deepseekDetail(
    'test',
    records.map(([type, data], seq) => ({ event: { type, data, seq, time: seq } })),
  ).turns!;
  expect(turns.map(({ task, steps }) => workTurnOutput(task, steps))).toEqual([
    { summary: 'Report generated.\nWORK_NEEDS_INPUT', noOutput: true },
    { summary: 'Report generated.' },
  ]);
});
