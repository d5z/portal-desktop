import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createDeliveryFixture } from './delivery-fixture';

async function submit(reply: string) {
  const f = await createDeliveryFixture();
  // Only the reply names the files. Plan requirements must not mask a parsing failure.
  const item = await f.make('交付报告');
  const next = await f.make('核对报告');
  await f.api('work/items/' + next.id + '/automation', {
    scene_id: f.scene,
    wakeup: { kind: 'task_done', itemId: item.id, executor: 'internal', instruction: '核对' },
  });
  await f.run(item);
  for (const name of ['report final.md', 'appendix.txt', 'input.csv'])
    await writeFile(path.join(f.project, name), name);
  await f.finish(reply + '\nWORK_DELIVERED');
  await f.reopen().collectResults();
  expect(f.tasks).toHaveLength(1);
  const saved = await f.get(item);
  const [receipt] = saved.executions!;
  const acceptance = await f.request('work/items/' + item.id + '/acceptance', {
    resultId: receipt.resultId,
    expectedVersion: 1,
  });
  await f.reopen().collectResults();
  return { f, item, next, saved, receipt, acceptance };
}

const windows = String.raw`[报告](C:\out\.hidden\bad name.txt)`;
const relative = '[报告](out/bad name.txt)';
const appendix = '[附件](appendix.txt)';

it.each([
  `本轮交付：${windows}，${appendix}`,
  `已完成。本轮交付：${windows}，${appendix}`,
  `本轮交付：${relative}，${appendix}`,
  `已完成。本轮交付：${relative}，${appendix}`,
  `本轮交付：${relative}`,
  `已完成。**本轮交付**：[报告](report final.md)，${appendix}`,
  `已完成。交付文件：\n- ${relative}\n- ${appendix}`,
  `本轮交付：\n- 主件：[报告](missing.md)\n- ${appendix}`,
  `本轮交付：${appendix}。\n\n参考：\n\n[旧稿](input.csv)\n\n另附：[附件](missing.csv)`,
  `本轮交付：${appendix}\n\n参考：\n- [旧稿](input.csv)\n\n**附件**：[附件](missing.csv)`,
  '[报告](missing.md)\n\n| 类型 | 文件 |\n|---|---|\n| 参考 | [旧稿](input.csv) |',
  `本轮交付：[报告](report%20final.md)，附件：${relative}`,
  `本轮交付：[报告](， ${appendix}`,
  `| 字段 | 内容 |\n|---|---|\n| 交付物 | ${relative}，${appendix} |`,
  `已完成。本轮交付：[报告](missing.md)，${appendix}`,
  `已完成。本轮交付：[报告](report%20final.md)；[附件](out/bad name.txt)`,
  `已完成。本轮交付：${appendix}；${windows}`,
])('blocks acceptance and wakeup for an incomplete declaration in %s', async (reply) => {
  const { f, item, next, saved, receipt, acceptance } = await submit(reply);
  expect(acceptance.status).toBe(409);
  expect(saved.stage).toBe('delivery_failed');
  expect(receipt.deliveryError).toBeTruthy();
  expect(receipt.deliveryVersion).toBeUndefined();
  expect(receipt.files).toBeUndefined();
  expect((await f.get(item)).acceptedResultId).toBeUndefined();
  expect((await f.get(next)).stage).toBe('todo');
  expect(f.tasks).toHaveLength(1);
});

it.each([
  [`本轮交付：[报告](<report final.md>)。参考：${windows}，[输入](input.csv)`, ['report final.md']],
  [`已完成。**本轮交付**：[报告](report%20final.md)，**参考**：${windows}`, ['report final.md']],
  [`交付物：\n- ${appendix}\n- 参考：${windows}`, ['appendix.txt']],
  [`交付物：${appendix}；输入文件：[输入](input.csv)。`, ['appendix.txt']],
  [`交付物：${appendix}；参考文档：[旧稿](missing.md)。`, ['appendix.txt']],
  [`Deliverables: ${appendix}; Input: [input](input.csv).`, ['appendix.txt']],
  [`| 字段 | 内容 |\n|---|---|\n| 交付物 | ${appendix}。参考：${windows} |`, ['appendix.txt']],
  [`参考：${windows}。本轮交付：${appendix}。正文示例 ${relative}`, ['appendix.txt']],
  [`本轮交付：${appendix}\n正文示例 ${relative}`, ['appendix.txt']],
  [
    `已完成。交付物：\n- **报告**：[主件](<report final.md>)\n- 附件：${appendix}\n- 参考：${windows}`,
    ['report final.md', 'appendix.txt'],
  ],
  [
    `已完成。本轮交付：[报告](report%20final.md)，${appendix}。参考：${relative}`,
    ['report final.md', 'appendix.txt'],
  ],
  [
    `示例：\`${windows}\`。本轮交付：[报告](<report final.md>)\n\n\`\`\`md\n交付物：${relative}\n\`\`\``,
    ['report final.md'],
  ],
] as const)('dispatches only the declared snapshots in %s', async (reply, expected) => {
  const { f, item, saved, receipt, acceptance } = await submit(reply);
  expect(acceptance.status).toBe(200);
  expect(saved.stage).toBe('review');
  expect((await f.get(item)).acceptedResultId).toBe(receipt.resultId);
  expect(receipt.files!.map((file) => file.name)).toEqual(expected);
  expect(f.tasks).toHaveLength(2);
  const inputs = f.tasks[1].brief!.split('\n').filter((line) => line.startsWith(f.root));
  expect(inputs).toEqual(receipt.files!.map((file) => file.path));
  for (const file of receipt.files!) await writeFile(file.source, 'REPLACED');
  expect(await Promise.all(inputs.map((file) => readFile(file, 'utf8')))).toEqual(expected);
});
