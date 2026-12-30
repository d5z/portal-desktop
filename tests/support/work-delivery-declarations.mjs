import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const report = '[报告](report.md)';
const missing = '[报告](missing.md)';
const appendix = '[附件](appendix.txt)';
const table = (header, main) =>
  `| ${header} | 文件 |\n|---|---|\n| 主件 | ${main} |\n| 附件 | ${appendix} |`;
const plain = '本次实现支持 Node.js，测试通过。答案为 `Math.PI`。结果取自 example.com。';

// null requires a rejected acceptance. An empty array is a valid text-only delivery.
function* declarations(projectDirectory) {
  for (const [suffix, main, expected] of [
    ['missing', missing, null],
    ['complete', report, ['report.md', 'appendix.txt']],
  ]) {
    yield ['field-' + suffix, `| 字段 | 内容 |\n|---|---|\n| 交付物 | ${main}，${appendix} |`, expected];
    yield ['control-' + suffix, table('类型', main), expected];
    yield ['header-' + suffix, table('交付物', main), expected];
    yield ['heading-' + suffix, '## 本轮交付：\n\n' + table('类型', main), expected];
    yield ['list-' + suffix, `## 本轮交付：\n\n- ${main}\n- ${appendix}`, expected];
  }
  yield ['broken', table('交付物', '[报告](out/bad name.txt)'), null];
  for (const [suffix, reference] of [['available', '[旧稿](input.csv)'], ['missing', missing]]) {
    const list = `本轮交付：\n- 主件：${report}\n- 参考：`;
    yield ['nested-' + suffix, list + '\n  - ' + reference, ['report.md']];
    yield ['flat-' + suffix, list + reference, ['report.md']];
    yield ['annotated-' + suffix, `本轮交付：${report}，参考（仅供对照）：${reference}`, ['report.md']];
  }
  yield ['ordinary', `本轮交付：${report}，${appendix}。参考：[旧稿](input.csv)`, ['report.md', 'appendix.txt']];
  yield ['sentence', `本轮交付：${report}。参考（仅供对照）：[旧稿](input.csv)`, ['report.md']];
  const absolute = path.join(projectDirectory, 'report.md');
  yield ['missing-after-reference', `本轮交付：${report}。\n\n参考：\n\n[旧稿](input.csv)\n\n另附：[附件](missing.csv)`, null];
  yield ['reference-table', `${missing}\n\n| 类型 | 文件 |\n|---|---|\n| 参考 | [旧稿](input.csv) |`, null];
  yield ['input-field', `交付物：${report}；输入文件：[输入](input.csv)。`, ['report.md']];
  yield ['literal-source', `本轮交付：${report}。原件路径是${absolute}（以报告为准）。`, ['report.md']];
  for (const header of ['类别', '交付物']) {
    for (const plan of ['交付报告', '必须交付 report.md']) {
      for (const present of [false, true]) {
        yield [
          [header, plan, present].join('-'),
          `| ${header} | 文件 |\n|---|---|\n| 主件 | [报告](${absolute}) |`,
          present ? ['report.md'] : null,
          plan,
        ];
      }
    }
  }
  yield ['checksum', '本轮交付：[校验清单](SHA256SUMS)', ['SHA256SUMS']];
  const checksum = directory => '本轮交付：[校验清单](<' + path.join(directory, 'SHA256SUMS') + '>)';
  yield ['checksum-output', checksum, ['SHA256SUMS']];
  yield ['checksum-output-missing', checksum, null];
  yield ['plain', plain, []];
}

export async function runDeliveryDeclarations({ page, root, projectDirectory, tasks, details }) {
  await page.waitForFunction(() => window.workApp?.work.snapshot?.items);
  const request = (resource, body, api = 'work') => page.evaluate(
    ([resource, body, api]) => window.workApp.work.workRequest(resource, body ? 'POST' : 'GET', body, api),
    [resource, body, api],
  );
  const project = await request('projects', { directory: projectDirectory }, 'subagent');
  const create = title => request('items', { title, projectId: project.id, executor: 'internal' });
  const observations = [];
  for (const [id, reply, expected, plan] of declarations(projectDirectory)) {
    const item = await create(plan ?? '交付报告');
    const next = await create('核对报告');
    const base = 'items/' + item.id;
    const target = 'items/' + next.id;
    await request(target + '/automation', {
      scene_id: 'scene-main',
      wakeup: { kind: 'task_done', itemId: item.id, executor: 'internal', instruction: '核对报告' },
    });
    const launch = await request(base + '/runs', { scene_id: 'scene-main' });
    const worker = tasks.find(row => row.id === launch.task_id);
    assert.equal(worker.workdir, projectDirectory);
    const count = tasks.length;
    const inOutput = typeof reply === 'function';
    const directory = inOutput ? JSON.parse(worker.brief.split('本轮交付目录：').at(-1)) : projectDirectory;
    if (inOutput) assert.ok(directory.startsWith(path.join(root, 'work-projects', 'outputs') + path.sep));
    const source = name => path.join(directory, name);
    const original = name => id + '/' + name;
    for (const name of ['report.md', 'appendix.txt', 'input.csv', 'SHA256SUMS'])
      await writeFile(source(name), original(name));
    if (plan && !expected) await rm(source('report.md'));
    if (inOutput && !expected) await rm(source('SHA256SUMS'));
    worker.endedAt = Date.now();
    const output = inOutput ? reply(directory) : plan ? reply : reply + '\nWORK_DELIVERED';
    details[worker.id].steps.push({ kind: 'message', at: worker.endedAt, output });
    worker.status = 'done';
    await page.waitForFunction(id => window.workApp.work.snapshot.items.some(row =>
      row.id === id && ['review', 'delivery_failed'].includes(row.stage)), item.id);
    const saved = await request(base);
    const receipt = saved.executions.at(-1);
    assert.equal(tasks.length, count, 'No automatic dispatch before acceptance');
    const response = await page.evaluate(async ({ base, resultId }) => {
      const result = await fetch('beings://desktop/api/work/' + base + '/acceptance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': 'fixture-being' },
        body: JSON.stringify({ resultId, expectedVersion: 1 }),
      });
      return { status: result.status, error: result.ok ? null : await result.text() };
    }, { base, resultId: receipt.resultId });
    if (response.status === 200)
      await page.waitForFunction(id => window.workApp.work.snapshot.items.some(row =>
        row.id === id && row.runIds?.length), next.id);
    await page.evaluate(() => window.workApp.work.refresh());
    const after = await request(base);
    const following = await request(target);
    const archive = receipt.files ?? [];
    const fileRoute = 'results/' + encodeURIComponent(receipt.resultId) + '/files/';
    const outside = await page.evaluate(async route => {
      const response = await fetch('beings://desktop/api/work/' + route, {
        headers: { 'X-Being-Endpoint': 'fixture-being' },
      });
      return response.status;
    }, fileRoute + archive.length);
    assert.equal(outside, 404);
    for (const [index, file] of archive.entries()) {
      const bytes = Buffer.from(original(file.name));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const snapshot = await request(fileRoute + index);
      assert.equal(file.source, source(file.name));
      assert.equal(file.path, path.join(root, 'work-projects', 'deliveries', sha256, file.name));
      assert.equal(file.sha256, sha256);
      assert.equal(file.bytes, bytes.length);
      assert.equal(snapshot.path, file.path);
      assert.equal(snapshot.acceptedSha256, sha256);
      assert.deepEqual(await readFile(snapshot.path), bytes);
    }
    for (const name of expected ?? []) await writeFile(source(name), 'REPLACED');
    const launches = tasks.slice(count);
    const briefs = launches.map(row => row.brief);
    const paths = briefs.flatMap(brief => brief.split('\n').filter(line => path.isAbsolute(line)));
    const consumed = await Promise.all(paths.map(async file => {
      assert.ok(file.startsWith(root + path.sep));
      return readFile(file, 'utf8');
    }));
    const observed = {
      before: saved.stage, after: after.stage, status: response.status,
      accepted: after.acceptedResultId, version: receipt.deliveryVersion, error: !!receipt.deliveryError,
      files: archive.map(file => file.name), wakeups: launches.length, paths, consumed,
      leaked: briefs.some(brief => brief.includes(directory) || brief.includes('input.csv') || brief.includes('](')),
    };
    console.log(JSON.stringify({ id, output, expected, observed, archive, outside, response, briefs, error: receipt.deliveryError }));
    assert.deepEqual(following.runIds, launches.map(task => task.id));
    if (!launches.length) assert.equal(following.stage, 'todo');
    if (id === 'plain') assert.ok(briefs[0].includes(plain));
    const ok = expected !== null;
    observations.push({ id, observed, required: {
      before: ok ? 'review' : 'delivery_failed', after: ok ? 'done' : 'delivery_failed',
      status: ok ? 200 : 409, accepted: ok ? receipt.resultId : undefined,
      version: ok ? 1 : undefined, error: !ok, files: expected ?? [],
      wakeups: ok ? 1 : 0, paths: archive.map(file => file.path), consumed: (expected ?? []).map(original),
      leaked: false,
    } });
  }
  // Keep observations for every counterexample even when an earlier case failed.
  for (const { id, observed, required } of observations) assert.deepEqual(observed, required, id);
  assert.equal(tasks.length, observations.length + observations.filter(row => row.required.wakeups).length);
  console.log('PASS', observations.length, 'Electron declarations, acceptance, dispatch and archived bytes');
}
