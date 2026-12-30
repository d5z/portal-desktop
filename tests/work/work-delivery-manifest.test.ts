import { createHash } from 'node:crypto';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { localFileReference } from '../../desktop/shared/files/local';
import { archiveWorkDeliveries } from '../../desktop/main/work/deliveries';
import { deliveryManifest, deliveryNotes } from '../../desktop/main/work/delivery-manifest';
import { createDeliveryFixture } from './delivery-fixture';

const primary = '[主件](report.md)';
const extra = '[附件](data.csv)';
const reference = '[旧稿](input.csv)';

it.each([
  `本轮交付：\n- ${primary}\n- 参考（可选）：\n  - 资料：\n    - ${reference}\n- ${extra}`,
  `本轮交付：\n参考：${reference}\n主件：${primary}\n附件：${extra}`,
  `本轮交付：${primary}，参考（仅供查验，不交付）：${reference}；附件：${extra}`,
  `本轮交付：${primary}。\n\n参考：\n\n${reference}\n\n另附${extra}`,
  `本轮交付：${primary}\n\n输入文件：\n- 附件：${reference}\n\n附件：\n- ${extra}`,
  `本轮交付：${primary}；补充说明：${reference}；附件：${extra}`,
  `本轮交付：\n报告：${primary}\n参考：${reference}\n附件：${extra}`,
  `| 文件 |\n|---|\n${primary}\n${extra}\nWORK_DELIVERED`,
  `本轮交付：\n\n${primary}\n\n${extra}\n\n参考 (旧版)：\n\n${reference}`,
  `## 本轮交付\n\n### 主件\n${primary}\n\n### 参考\n${reference}\n\n### 附件\n${extra}`,
  `| 交付物 | 文件 | 参考（可选） |\n|---|---|---|\n| 主件 | ${primary} | ${reference} |\n| 附件 | ${extra} | [错链](bad name.txt) |`,
  `| 字段 | 内容 |\n|---|---|\n| 交付物 | ${primary}，${extra} |\n| 参考 (仅对照) | ${reference} |`,
  `| 交付物 | 文件 |\n|---|---|\n| 主件 | ${primary} |\n| 参考（旧版） | ${reference} |\n| 附件 | ${extra} |`,
  `本轮交付：${primary}（参考：${reference}）\n- 附件：${extra}`,
  `| 交付物 | 链接 |\n|---|---|\n| 主件 | ${primary} |\n| 附件 | ${extra} |\n上传完毕。`,
  `| 交付物 | 文件 | 备注 |\n|---|---|---|\n| 主件 | ${primary} | ${reference} |\n| 附件 | ${extra} | - |`,
  `## Deliverables\n\n${primary}\n\n${extra}\n\n## References\n\n- ${reference}`,
])('uses the enclosing field and restores sibling scope in %s', (summary) => {
  expect(deliveryManifest(summary)).toMatchObject({
    references: ['report.md', 'data.csv'],
    inferred: false,
    invalid: undefined,
  });
  expect(deliveryNotes(summary)).not.toMatch(/report\.md|data\.csv|input\.csv|bad name\.txt/);
});

it.each([
  '交付文件：',
  '## 本轮交付\n\n| 类型 | 链接 |\n| --- | --- |\n| 主件 | |',
  '## 本轮交付\n\n| 类型 | 链接 |\n| --- | --- |\n| 主件 | |\n| 附件 | [附件](data.csv) |',
  '## 本轮交付\n\n| 主件 | 附件 |\n| --- | --- |\n| | [附件](data.csv) |',
  '| 类别 | 交付物 |\n|---|---|\n| 主件 | |\n| 附件 | [附件](data.csv) |',
  '| 交付物 | 文件 |\n|---|---|\n| 主件 | .env |\n| 附件 | [附件](data.csv) |',
  '本轮交付：[清单](secret)',
  '本轮交付：[报告][undefined]',
  '本轮交付：[报告](%00.md)',
  '交付文件：\n\n| 交付物 | 文件 |\n|---|---|\n| 主件 | |\n| 附件 | [附件](data.csv) |',
  '| 交付物 | 文件 |\n|---|---|\n| 主件 | [报告](bad name.txt) |\n| 附件 | [附件](data.csv) |',
  '| 交付物 | 文件 |\n|---|---|\n| 主件 | |',
  '| 交付物 | 文件 |\n|---|---|',
])('never accepts an empty or malformed file declaration in %s', async (summary) => {
  const { root, project } = await createDeliveryFixture();
  await writeFile(path.join(project, 'secret'), 'PRIVATE');
  await writeFile(path.join(project, 'data.csv'), 'OTHER');
  await expect(archiveWorkDeliveries(root, project, summary)).rejects.toThrow(/路径/);
});

it('keeps text-only reports and reference tables independent of required file cells', () => {
  const summary =
    '## 本轮交付\n\n| 指标 | 数值 |\n| --- | --- |\n| 通过 | 3 |\n\n' +
    '## 参考\n\n| 主件 | 附件 |\n| --- | --- |\n| | [旧附件](input.csv) |';
  expect(deliveryManifest(summary)).toMatchObject({ references: [], invalid: undefined });
  expect(deliveryNotes(summary)).toContain('| 通过 | 3 |');
});

it.each([
  '本次实现支持 Node.js，测试通过。',
  '本次实现支持 Node.js',
  '本轮交付：本次实现支持 Node.js，测试通过。',
  '本轮交付：支持 JavaScript 和 Node.js。',
  '## 本轮交付\n\n答案为 `Math.PI`。结果取自 example.com。\n通过 `object.value` 读取。',
  '本轮交付：`Math.PI` 是答案。',
  '## 本轮交付\n\n核心指标：`object.value`',
  '## 本轮交付\n\n新增功能支持 `Node.js`。',
  '本轮交付：\n这是正文，支持 Node.js。',
  '## 本轮交付\n\n已修复 README.md。',
  '本轮交付：\n\n已修改 src/index.ts，所有测试通过。',
  '已修复 README.md。',
  'Updated src/index.ts, tests passed.',
  '已验证 JavaScript 和 Node.js。',
])('keeps ordinary prose out of the file manifest in %s', async (summary) => {
  const { root, project } = await createDeliveryFixture();
  await writeFile(path.join(project, 'Node.js'), 'unrelated');
  await writeFile(path.join(project, 'README.md'), 'unrelated');
  expect(await archiveWorkDeliveries(root, project, summary)).toEqual([]);
  expect(deliveryNotes(summary)).toBe(summary);
});

it.each([
  '交付文件：report final.md，data final.csv',
  '交付物：report final.md，data final.csv',
  '交付物：report final.md，data final.csv。',
  '本轮交付：report final.md 和 data final.csv',
])('checks every multi-word file in an explicit list in %s', (summary) => {
  expect(deliveryManifest(summary).references).toEqual(['report final.md', 'data final.csv']);
});

it.each([
  `本轮交付：${primary}，${extra}；已对照${reference}`,
  `本轮交付：${primary}；${extra}，原始记录在${reference}`,
  `本轮交付：${primary}\n${extra}\n资料来自${reference}`,
  `本轮交付：${primary}、附件 \`data.csv\`，其他文档见 \`input.csv\``,
  `Deliverables: ${primary} and ${extra}, previously based on ${reference}.`,
  `## 本轮交付\n\n${primary}，旧版存放在${reference}；附件：${extra}`,
  `本轮交付：report.md，data.csv，旧版存放在${reference}`,
  `本轮交付：${primary}，另附数据 ${extra}，分析来自${reference}`,
  `本轮交付：${primary}，以及附件 ${extra}，分析来自${reference}`,
  `## 本轮交付\n\n${primary}，补充说明：${reference}；附件：${extra}`,
])('ends the file list at prose and resumes at explicit file fields in %s', (summary) => {
  expect(deliveryManifest(summary).references).toEqual(['report.md', 'data.csv']);
  expect(deliveryNotes(summary)).not.toContain('input.csv');
});

it('checks a bare attachment after a Markdown file in the same list', () => {
  expect(deliveryManifest(`本轮交付：${primary}、missing.csv。`).references).toEqual([
    'report.md',
    'missing.csv',
  ]);
});

it('keeps explicit code-formatted file fields and checksum table cells mandatory', () => {
  const summary =
    '交付物：`report.bin`、`data.csv`。\n\n| 类别 | 文件 |\n|---|---|\n| 附件 | `SHA256SUMS` |';
  expect(deliveryManifest(summary).references).toEqual(['report.bin', 'data.csv', 'SHA256SUMS']);
});

it.each([
  '**交付物**：`report.md` 和 `data.csv`。',
  '已完成。本轮交付：主件 `report.md`、附件 `data.csv`。',
  '## 本轮交付\n\n**报告**：`report.md`\n\n**附件**：`data.csv`',
])('preserves code-formatted files in %s', (summary) => {
  expect(deliveryManifest(summary).references).toEqual(['report.md', 'data.csv']);
});

it.each([
  '交付物：report.md，out/data.csv',
  '## 本轮交付\n- report.md\n- out/data.csv',
  '| 交付物 | 文件 | 参考 |\n|---|---|---|\n| 主件 | out/data.csv | input.csv |',
])('removes bare relative files only at the declared positions in %s', (summary) => {
  const website = '[说明](https://example.org/out/data.csv)';
  const notes = deliveryNotes(website + '\n\n' + summary + '\n\n' + website);
  expect(notes.split(website)).toHaveLength(3);
  expect(notes.replaceAll(website, '')).not.toMatch(/report\.md|out\/data\.csv|input\.csv/);
});

it('keeps declared files alongside prose after the delivery section', () => {
  const summary = `本轮交付：${primary}\n\n支持 Node.js，测试通过。\n\n附件：data.csv`;
  expect(deliveryManifest(summary)).toMatchObject({
    references: ['report.md', 'data.csv'],
    inferred: false,
    invalid: undefined,
  });
});

it.each([
  '本轮交付：[报告](missing.md)',
  '本轮交付：\nmissing.md',
  '本轮交付：\n\nmissing.md',
  '## 本轮交付\n\nmissing.md',
  'missing.md',
  '本轮交付：missing report.md',
  '交付文件：missing report.md，data.csv',
])('keeps explicit files mandatory in %s', (summary) => {
  const manifest = deliveryManifest(summary);
  expect(manifest.inferred).toBe(false);
  expect(manifest.references[0]).toMatch(/^missing(?: report)?\.md$/);
});

it('checks a standalone relative name even beside an all-reference file table', () => {
  const summary =
    'report.md\n\n| 类型 | 文件 |\n|---|---|\n| 参考 | [稿件](old.md) |\nWORK_DELIVERED';
  expect(deliveryManifest(summary)).toMatchObject({
    references: ['report.md'],
    inferred: false,
    invalid: undefined,
  });
});

it('removes local references from notes even with no archived files in an old result', () => {
  const summary =
    '说明见[网页](https://example.org/a.md)。\n\n参考（只读）：[稿件][id]\n\n[id]: /private/old.md\n\n`/tmp/input.csv`';
  expect(deliveryNotes(summary)).not.toMatch(/old\.md|input\.csv|\[id\]/);
  expect(deliveryNotes(summary)).toContain('说明见[网页](https://example.org/a.md)');
});

it('preserves ordinary dotted words, URLs and code alongside a file reference', () => {
  const text =
    '本次实现支持 Node.js，测试通过。\n版本见[说明](https://example.org/report.md)。\n' +
    '返回 `Math.PI` 和 `object.value`。\nexample.com\n本次实现支持 Node.js';
  expect(deliveryNotes('report.md\n\n' + text)).toBe(text);
});

it('recognizes literal absolute field values and omits writable originals and references', async () => {
  const { root, project } = await createDeliveryFixture();
  const report = path.join(project, 'report.md');
  await writeFile(report, 'primary');
  const summary = `本轮交付：${report}，参考（仅供对照）：${path.join(project, 'input.csv')}`;
  expect((await archiveWorkDeliveries(root, project, summary)).map((file) => file.source)).toEqual([
    report,
  ]);
  expect(deliveryNotes(summary)).not.toContain(project);
});

it('validates a required checksum, retries in the assigned directory and sends its fixed bytes', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('必须交付 SHA256SUMS');
  const next = await f.make('校验');
  const base = 'work/items/' + item.id;
  await f.api('work/items/' + next.id + '/automation', { scene_id: f.scene, dependsOn: [item.id] });
  await f.run(item);
  await f.finish('已完成。');
  expect((await f.get(item)).executions![0].deliveryError).toContain('SHA256SUMS');
  await f.run(item);
  const output = (await f.get(item)).runDeliveryDirectories![f.tasks[1].id];
  const source = path.join(output, 'SHA256SUMS');
  await writeFile(path.join(f.project, 'SHA256SUMS'), 'NOT SELECTED');
  await f.finish('[校验](<' + source + '>)');
  const failed = (await f.get(item)).executions![1];
  expect(failed.deliveryError).toContain(source);
  expect(failed.deliveryVersion).toBeUndefined();
  await writeFile(source, 'V1');
  await f.api(base + '/retry-archive', { resultId: failed.resultId });
  const run = (await f.get(item)).executions![1];
  const sha256 = createHash('sha256').update('V1').digest('hex');
  const snapshot = path.join(f.root, 'work-projects', 'deliveries', sha256, 'SHA256SUMS');
  expect(run.files).toEqual([{ source, path: snapshot, name: 'SHA256SUMS', sha256, bytes: 2 }]);
  await f.accept(item);
  await writeFile(source, 'V2');
  await f.reopen().collectResults();
  await f.run(next);
  const brief = f.tasks.at(-1)!.brief!;
  expect(brief).not.toContain(source);
  expect(brief.split('\n').filter((line) => line.startsWith(f.root))).toEqual([snapshot]);
  expect(await readFile(snapshot, 'utf8')).toBe('V1');
});

it('supports checksum supplements by explicit file URL, keeping the original version', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('提交');
  await f.run(item);
  await f.finish('首版');
  const original = (await f.get(item)).executions![0];
  const source = path.join(f.project, 'SHA512SUMS');
  await writeFile(source, 'sums');
  await f.api('work/items/' + item.id + '/artifacts', {
    result_id: original.resultId,
    value: pathToFileURL(source).href,
  });
  const [first, second] = (await f.get(item)).executions!;
  expect(first).toEqual(original);
  expect(second).toMatchObject({ deliveryVersion: 2, files: [{ source, name: 'SHA512SUMS' }] });
  expect(await readFile(second.files![0].path, 'utf8')).toBe('sums');
});

it('does not expand generic links, inline guesses, directories, hidden files or remote shares', async () => {
  const { root, project } = await createDeliveryFixture();
  await writeFile(path.join(project, 'SHA256SUMS'), 'only when declared');
  expect(localFileReference('SHA256SUMS')).toBeUndefined();
  for (const reply of [
    '示例 `SHA256SUMS`',
    '单词 SHA256SUMS',
    '参考：[文件](SHA256SUMS)',
    '本轮交付：纯文字总结。',
  ]) {
    expect(await archiveWorkDeliveries(root, project, reply)).toEqual([]);
  }
  await mkdir(path.join(project, 'CHECKSUMS'));
  await writeFile(path.join(project, '.env'), 'PRIVATE');
  for (const target of [
    'CHECKSUMS',
    '.env',
    'file://server/SHA256SUMS',
    '//server/SHA256SUMS',
    '%00/SHA256SUMS',
  ]) {
    await expect(
      archiveWorkDeliveries(root, project, `交付物：[校验](${target})`),
    ).rejects.toThrow();
  }
});

it.skipIf(process.platform === 'win32')(
  'rejects escaped and disguised checksum targets',
  async () => {
    const { root, project } = await createDeliveryFixture();
    for (const [name, file] of [
      ['SHA256SUMS', path.join(root, 'outside.txt')],
      ['CHECKSUMS', path.join(project, 'secret')],
    ]) {
      await writeFile(file, 'PRIVATE');
      await symlink(file, path.join(project, name));
      await expect(
        archiveWorkDeliveries(root, project, `本轮交付：[${name}](${name})`),
      ).rejects.toThrow();
    }
  },
);

it('distinguishes explicit checksums from commands and version numbers', () => {
  const summary = '本轮交付：版本 1.0，`pnpm test` 全部通过。';
  expect(deliveryManifest(summary)).toMatchObject({ references: [], invalid: undefined });
  expect(deliveryNotes(summary)).toBe(summary);
  expect(deliveryManifest(`本轮交付：${primary}\n校验文件：[校验](SHA256SUMS)`).references).toEqual(
    ['report.md', 'SHA256SUMS'],
  );
});
