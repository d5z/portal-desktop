import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  assertDelivery,
  assertFreshTask,
  survivingProcesses,
} from './subagent-windows-restart.mjs';

test('a surviving tool is detected after its shell exits, ignoring reused process IDs', () => {
  const tool = { parent: 12, pid: 13, created: 110 };
  const row = { pid: 11, created: 100, exit: 120, tool };
  const lateChild = { parent: row.pid, pid: 14, created: 119 };
  const unrelated = [
    { ...tool, created: 140 },
    { ...tool, parent: 15 },
    { ...lateChild, created: 90 },
    { ...lateChild, created: 121 },
  ];
  assert.deepEqual(survivingProcesses(row, [tool, ...unrelated]), [tool]);
  assert.deepEqual(
    survivingProcesses({ pid: row.pid, launched: 98, exit: row.exit }, [...unrelated, lateChild]),
    [lateChild],
  );
});

test('expected text retained after a nonzero exit does not prove completion', () => {
  const text = 'complete output';
  assertFreshTask({ status: 'done', result_head: text }, text);
  const failed = { status: 'failed', result_head: text, error: 'process exited with code 1' };
  assert.throws(() => assertFreshTask(failed, text), assert.AssertionError);
});

test('a successful local acknowledgement requires exactly one matching delivery', () => {
  const callback = { task_id: 'original', result: { status: 'interrupted' } };
  const verify = (callbacks) => assertDelivery(callbacks, callback.task_id, 'interrupted');
  verify([callback, { ...callback, task_id: 'other' }]);
  assert.throws(() => verify([]), assert.AssertionError);
  assert.throws(() => verify([callback, callback]), assert.AssertionError);
  assert.throws(() => verify([{ ...callback, result: { status: 'done' } }]), assert.AssertionError);
});
