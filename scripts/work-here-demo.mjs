// Builds a three-layer task tree in a temporary store through the task service's own routes and commands, then prints
// what `@work here` answers next to what the store file on disk holds: the parentId chain and each check's verdict.
// It touches nothing outside its temporary directory and talks to no Being.
//
//   node scripts/work-here-demo.mjs
//
// Exit code 0 when the path and the checks of 我在哪 match the store file, 1 when they do not.
import { build } from 'esbuild';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = await mkdtemp(path.join(os.tmpdir(), 'work-here-demo-'));
// The task service is TypeScript: bundle it as it is, with its packages left to Node, which finds them from inside the repository.
const bundle = path.join(repo, 'node_modules', '.cache', `work-here-demo-${process.pid}.mjs`);
let matches = false;
try {
  await build({ stdin: { contents: `export { WorkNetwork } from './desktop/main/portal/work-network';\nexport { workHereCap } from './desktop/main/portal/work-here';`, resolveDir: repo, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent' });
  const { WorkNetwork, workHereCap } = await import(pathToFileURL(bundle).href);

  const endpoint = 'https://fixture.test/alice', scene = 'demo-scene';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: process.pid, endpoint }), async url => { throw new Error(`no Portal here: ${url}`); });
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  network.sceneIds = () => [scene];
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: process.pid, nonce: 'demo' }));

  /** A person at the desktop, on the task routes. */
  const person = async (route, body) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    if (!response.ok) throw new Error(`${route}: HTTP ${response.status} ${await response.text()}`);
    return response.json();
  };
  /** The Being, on its command channel. */
  const being = async (verb, input = {}) => JSON.parse(await network.context(`${verb} ${JSON.stringify(input)}`, undefined, scene));
  const fields = { description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '' };

  // Three layers. The person writes the two above; the Being notes the third from what the person said.
  const top = await person('items', { ...fields, title: '办年会', parentId: '', goal: '十二月办成年会' });
  const middle = await person('items', { ...fields, title: '做活动报名页', parentId: top.id, acceptanceCriteria: '报名页能打开' });
  const leaf = await being('create', { title: '接上确认邮件', parentId: middle.id, goal: '提交报名后 1 分钟内收到确认邮件',
    acceptanceCriteria: ['提交后能收到确认邮件', '邮件里有活动时间和地点', '重复提交只发一封', '退信会记下来'],
    origin: { messageRef: 'msg_1042', excerpt: '报名之后要给人发一封确认邮件，写清楚时间地点。' } });
  // Two more tasks of the Being that are not the one in hand: they may only show up in the count.
  for (const title of ['整理活动照片', '订会议室']) {
    const other = await person('items', { ...fields, title, parentId: '' });
    await being('claim', { item_id: other.id, reason: '这件归我跟' });
    await being('end', { item_id: other.id, outcome: 'putback', reason: '先做确认邮件' });
  }
  await being('claim', { item_id: leaf.id, reason: '确认邮件归我跟' });
  await person(`items/${leaf.id}/deliveries`, { summary: '确认邮件接好了' });
  const criteria = (await being('here')).held.checks.map(row => row.criterionId);
  await being('verdict', { item_id: leaf.id, criterionId: criteria[0], result: 'pass', evidence: 'npx vitest run tests/mail.test.ts，exit 0' });
  await being('verdict', { item_id: leaf.id, criterionId: criteria[1], result: 'return', evidence: '邮件里只有时间，没有地点。run_20261129_01' });
  await being('verdict', { item_id: leaf.id, criterionId: criteria[2], result: 'not_run', evidence: '测试邮箱今天限流，没跑成。exit 75' });

  const here = await being('here');
  console.log('══ @work here 的 text ══');
  console.log(here.text);
  console.log(`\n（${here.text.length} 个字符，上限 workHereCap = ${workHereCap}）`);

  // The store, read from the file the task service wrote and not from an answer of the service.
  const directory = path.join(root, 'work-projects', 'items');
  const [file] = (await readdir(directory)).filter(name => name.endsWith('.json'));
  const store = JSON.parse(await readFile(path.join(directory, file), 'utf8'));
  const chain = [];
  for (let row = store.items.find(item => item.id === leaf.id); row; row = store.items.find(item => item.id === row.parentId)) chain.unshift(row);
  console.log(`\n══ 存储文件里的 parentId 链（${path.join('work-projects', 'items', file)}）══`);
  for (const [index, row] of chain.entries()) console.log(`${index + 1}. ${row.title}  id=${row.id}  parentId=${row.parentId || '（无，根）'}`);

  const subject = chain.at(-1);
  const version = subject.latestDelivery?.version ?? Math.max(0, ...(subject.executions || []).map(run => run.deliveryVersion || 0));
  const words = { pass: '通过', return: '被退回', not_run: '没跑成', undeterminable: '判不了', pending: '没判' };
  const checks = subject.criteria.map((criterion, index) => {
    const verdict = store.verdicts.filter(row => row.criterionId === criterion.id && row.deliveryVersion === version).at(-1);
    return { number: index + 1, text: criterion.text, result: verdict?.result ?? 'pending', verdictId: verdict?.id };
  });
  console.log(`\n══ 存储文件里的检查项判定（对第 ${version} 版成果）══`);
  for (const row of checks) console.log(`${row.number}. ${row.text}：${words[row.result]}${row.verdictId ? `  （${row.verdictId}）` : '  （没有判定记录）'}`);

  const samePath = JSON.stringify(here.held.path.map(row => row.title)) === JSON.stringify(chain.map(row => row.title))
    && chain.every((row, index) => here.text.includes(`\n${index + 1}. ${row.title}（`));
  const sameChecks = JSON.stringify(here.held.checks.map(row => [row.number, row.text, row.result])) === JSON.stringify(checks.map(row => [row.number, row.text, row.result]))
    && checks.every(row => here.text.includes(`\n${row.number}. ${row.text}：${words[row.result]}\n`));
  const others = store.items.filter(item => !chain.includes(item));
  const quiet = others.every(item => !JSON.stringify(here).includes(item.title) && !JSON.stringify(here).includes(item.id));
  console.log('\n══ 对照 ══');
  console.log(`路径与存储的 parentId 链一致：${samePath}`);
  console.log(`检查项与存储的判定一致：${sameChecks}`);
  console.log(`另外 ${others.length} 件任务的标题和 ID 都不在输出里：${quiet}`);
  console.log(`长度不超过上限：${here.text.length <= workHereCap}`);
  matches = samePath && sameChecks && quiet && here.text.length <= workHereCap;
} finally {
  await rm(root, { recursive: true, force: true });
  await rm(bundle, { force: true });
}
process.exit(matches ? 0 : 1);
