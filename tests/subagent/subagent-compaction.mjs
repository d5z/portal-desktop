// Exercise the bundled SDK's own compaction and retry loop, including its separate summary stream.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function runCompactionCases({
  workspace,
  root,
  spawnCase,
  finish,
  call,
  until,
  callbacks,
  report,
  setModel,
}) {
  const marker = 'KEEP-9471';
  for (let i = 1; i <= 7; i++)
    await writeFile(path.join(workspace, `part-${i}.txt`), `PAGE-${i}\n` + 'abcdefghij'.repeat(1800));
  for (const name of ['twice', 'cancel', 'preflight', 'slow', 'idle', 'length', 'empty', 'rejected', 'persistent']) {
    const requests = [];
    const preflight = name === 'cancel' || name === 'preflight';
    let work = 0,
      summaries = 0;
    setModel(async (d, res) => {
      const summary = !d.tools?.length;
      const text = JSON.stringify(d.messages);
      const n = summary ? ++summaries : ++work;
      const receipts = d.messages.filter((m) => m.role === 'tool');
      const calls = d.messages.flatMap((m) => m.tool_calls ?? []);
      requests.push({
        summary,
        n,
        bytes: Buffer.byteLength(text),
        marker: text.includes(marker),
        receipts: receipts.length,
        paired: receipts.every((m) => calls.some((c) => c.id === m.tool_call_id)),
      });
      // After the first recovery, seven reads force Pi to split the same turn.
      const overflow = !preflight && (n === 1 || name === 'persistent' || (name === 'twice' && n === 9));
      if (summary ? name === 'rejected' || (name === 'preflight' && n === 1) : overflow) {
        const message = summary
          ? 'fixture refused summary'
          : "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.";
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              message,
              code: summary ? 'invalid_request' : 'context_length_exceeded',
            },
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (delta, finish_reason = null) =>
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'fixture-' + n,
              object: 'chat.completion.chunk',
              created: 1,
              model: d.model,
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n',
        );
      if (summary && name === 'cancel') {
        res.write(': waiting\n\n');
        return;
      }
      if (summary && ['slow', 'idle'].includes(name)) {
        for (let i = 0; i < 6 && !res.destroyed; i++) {
          if (name === 'slow') send({ reasoning_content: 'working' });
          else res.write(': ping\n\n');
          await delay(500);
        }
        if (res.destroyed) return;
      }
      if (summary) {
        if (name === 'length') send({ content: 'incomplete' }, 'length');
        else if (name === 'empty') send({ reasoning_content: 'no answer' }, 'stop');
        else
          send(
            { content: name !== 'twice' || n === 1 || text.includes(marker) ? marker : 'lost prior summary' },
            'stop',
          );
      } else if (name === 'twice' && (n <= 8 || n === 10)) {
        const write = n === 10;
        const args = write
          ? { path: 'after-compaction.txt', content: text.includes(marker) ? marker : 'lost' }
          : { path: `part-${n - 1}.txt` };
        send(
          {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call_' + n,
                type: 'function',
                function: { name: write ? 'portal_file_write' : 'portal_file_read', arguments: JSON.stringify(args) },
              },
            ],
          },
          'tool_calls',
        );
      } else send({ content: 'finished' }, 'stop');
      const prompt_tokens = preflight && !summary && n === 1 ? 120000 : 20;
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [],
            usage: { prompt_tokens, completion_tokens: 10, total_tokens: prompt_tokens + 10 },
          }) +
          '\n\n',
      );
      res.end('data: [DONE]\n\n');
    });
    const id = 'compact-' + name;
    if (preflight) assert.equal((await finish(await spawnCase(id))).status, 'done');
    const task = await spawnCase(id);
    if (name === 'cancel') {
      await until(() => summaries > 0, 5000);
      await call('portal_subagent_control', { action: 'cancel', task_id: task.task_id });
    }
    const result = await finish(task, 12000);
    if (name !== 'cancel') await until(() => callbacks.some((c) => c.task_id === task.task_id));
    const events = (await readFile(path.join(root, 'state', `task-${task.task_id}.jsonl`), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
    const row = {
      name: id,
      status: result.status,
      error: result.error,
      work,
      summaries,
      requests: requests.slice(),
      compactions: events.filter((e) => e.kind === 'compaction-end'),
      callbacks: callbacks.filter((c) => c.task_id === task.task_id).map((c) => c.result.status),
    };
    if (name === 'twice') row.file = await readFile(path.join(workspace, 'after-compaction.txt'), 'utf8');
    const entries = (await readFile(task.session_file, 'utf8')).trim().split('\n').map(JSON.parse);
    row.savedSummaries = entries.filter((e) => e.type === 'compaction').length;
    report.cases.push(row);
    const expected = name === 'cancel' ? 'cancelled' : name === 'twice' || name === 'slow' ? 'done' : 'failed';
    assert.equal(result.status, expected, id);
    assert.deepEqual(row.callbacks, name === 'cancel' ? [] : [expected], id);
    assert.equal(summaries, name === 'twice' ? 2 : 1, id);
    assert.ok(
      requests.every((request) => request.paired),
      id,
    );
    assert.equal(row.savedSummaries, name === 'twice' ? 2 : ['slow', 'persistent'].includes(name) ? 1 : 0, id);
    if (name === 'twice') {
      assert.equal(work, 11);
      assert.ok(requests.find((r) => r.summary && r.n === 2).marker);
      const resumed = requests.find((r) => !r.summary && r.n === 10);
      assert.ok(resumed.marker && resumed.receipts > 0 && resumed.receipts < 7);
      assert.equal(row.file, marker, 'The second compaction lost the previous summary');
      assert.equal(events.filter((e) => e.kind === 'tool' && e.name === 'portal_file_write').length, 1);
    }
    if (preflight) assert.equal(work, 1, 'A failed or cancelled preflight must not start a new model turn');
    if (name === 'preflight') {
      assert.match(result.error, /fixture refused summary/);
      const retryArgs = { action: 'retry', task_id: task.task_id };
      await assert.rejects(call('portal_subagent_control', retryArgs), /approval denied/i);
      assert.equal(work, 1);
      assert.equal(summaries, 1);
      const retry = await call('portal_subagent_control', retryArgs);
      assert.equal(retry.session_file, task.session_file);
      const recovered = await finish(retry);
      assert.equal(recovered.status, 'done');
      assert.equal(work, 2);
      assert.equal(summaries, 2);
      assert.ok(requests.at(-1).marker);
      assert.equal((await until(() => callbacks.find((c) => c.task_id === retry.task_id))).result.status, 'done');
      report.cases.push({
        name: 'compact-retry',
        status: recovered.status,
        requests: requests.slice(row.requests.length),
      });
    }
    if (name === 'persistent') assert.equal(work, 2, 'A persistent overflow must stop after one retry');
    if (name === 'idle') assert.match(result.error, /model made no progress/);
    if (name === 'length') assert.match(result.error, /output limit/);
    if (name === 'empty') assert.match(result.error, /empty context summary/);
    if (name === 'rejected') assert.match(result.error, /fixture refused summary/);
    console.log('PASS', id);
  }
}
