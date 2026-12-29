import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { LocalFilePreviews } from '../../desktop/main/app/local-file-preview';
import { createDeliveryFixture } from './delivery-fixture';

const name = '中文 报告 (终稿) 100%.txt';

it.each([
  ['.hidden', true],
  ['.hidden', false],
  ['(rev)', true],
  ['(rev)', false],
  ['普通', true],
  ['_rev', true],
] as const)('reads the accepted file in %s with adjacent file = %s', async (folder, adjacent) => {
  const f = await createDeliveryFixture();
  const source = path.join(f.project, 'out', folder, name);
  const sibling = path.join(f.project, 'out' + folder, name);
  await mkdir(path.dirname(source), { recursive: true });
  await writeFile(source, 'TARGET');
  if (adjacent) {
    await mkdir(path.dirname(sibling), { recursive: true });
    await writeFile(sibling, 'DECOY');
  }

  // A file URL also treats backslashes as separators on POSIX. Windows uses the native path.
  const root = process.platform === 'win32' ? f.project : pathToFileURL(f.project).href;
  const directory =
    folder === '_rev'
      ? `${root.replaceAll('\\', '/')}/out\\${folder}/`
      : `${root}\\out\\${folder}\\`;
  const link = `[报告](<${directory}${name.replace('%', '%25')}>)`;
  const item = await f.make('交付报告');
  const next = await f.make('读取已验收的报告');
  await f.api('work/items/' + next.id + '/automation', { scene_id: f.scene, dependsOn: [item.id] });
  await f.run(item);
  await f.finish(link);
  const receipt = (await f.get(item)).executions![0];
  expect(receipt.deliveryError).toBeUndefined();
  expect(receipt.files).toMatchObject([
    { source, name, sha256: createHash('sha256').update('TARGET').digest('hex') },
  ]);
  const result = 'work/results/' + receipt.resultId;
  const detail = await f.api(result + '?view=detail');
  expect(detail.entries).toContainEqual(expect.objectContaining({ field: 'summary', text: link }));
  const snapshot = await f.api(result + '/files/0');
  expect(snapshot.path).toBe(receipt.files![0].path);
  const previews = new LocalFilePreviews(() => f.project);
  expect((await previews.preview(snapshot.path)).text).toBe('TARGET');

  await f.accept(item);
  await writeFile(source, 'REPLACED');
  await f.reopen().collectResults();
  await f.run(next);
  const brief = f.tasks.at(-1)!.brief!;
  expect(brief).not.toContain(link);
  const paths = brief.split('\n').filter((line) => line.startsWith(f.root));
  expect(paths).toEqual([snapshot.path]);
  expect(await readFile(paths[0], 'utf8')).toBe('TARGET');
});

it.each([
  String.raw`[报告](<out\_rev/report.txt>)`,
  String.raw`[报告](<PROJECT_URL/out\_rev/report.txt>)`,
  String.raw`[报告](<out\.hidden\report.txt>)`,
  String.raw`[报告](out\(rev)\report.txt)`,
  String.raw`[报告](<C:\out\.hidden\%00.txt>)`,
  String.raw`[报告](C:\out\.hidden\bad name.txt)`,
  '[报告](C:/out/.hidden/bad name.txt)',
  '[报告](C:/out/(rev)/%00.txt)',
  '[报告](file:///C:/out/.hidden/bad name.txt)',
  String.raw`[报告](out\.hidden\bad name.txt)`,
  '交付物：\n- [报告](C:\\out\\.hidden\\bad name.txt)\n- `report.txt`',
  String.raw`[报告](<\\server\share\report.txt>)`,
  '[报告](file://server/share/report.txt)',
])('blocks acceptance and downstream selection for %s', async (link) => {
  const f = await createDeliveryFixture();
  for (const dir of ['out.hidden', 'out(rev)', 'out_rev', '']) {
    await mkdir(path.join(f.project, dir), { recursive: true });
    await writeFile(path.join(f.project, dir, 'report.txt'), 'DECOY');
  }
  const item = await f.make('交付报告');
  const next = await f.make('读取报告');
  await f.api('work/items/' + next.id + '/automation', { scene_id: f.scene, dependsOn: [item.id] });
  await f.run(item);
  const reply = link.replace('PROJECT_URL', pathToFileURL(f.project).href);
  await f.finish(reply + ' 另一个任务使用 `report.txt`。');
  const saved = await f.get(item);
  const receipt = saved.executions![0];
  expect(saved.stage).toBe('delivery_failed');
  expect(receipt.deliveryError).toBeTruthy();
  expect(receipt.files).toBeUndefined();
  expect(receipt.deliveryVersion).toBeUndefined();
  const acceptance = await f.request('work/items/' + item.id + '/acceptance', {
    resultId: receipt.resultId,
    expectedVersion: 1,
  });
  expect(acceptance.status).toBe(409);
  expect((await f.request('work/items/' + next.id + '/runs', { scene_id: f.scene })).status).toBe(
    409,
  );
  expect(f.tasks).toHaveLength(1);
});
