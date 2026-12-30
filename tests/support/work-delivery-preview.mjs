import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const diskHash = async file => hash(await readFile(file));

export async function runDeliveryPreview({ app, page, projectDirectory, tasks, details, output }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => window.workApp?.work.snapshot?.items);
  const request = (resource, body, api = 'work') => page.evaluate(
    ([resource, body, api]) => window.workApp.work.workRequest(resource, body ? 'POST' : 'GET', body, api),
    [resource, body, api],
  );
  const project = await request('projects', { directory: projectDirectory }, 'subagent');
  const create = title => request('items', { title, projectId: project.id, executor: 'internal' });
  const item = await create('交付海报');
  const base = 'items/' + item.id;
  const launch = id => request('items/' + id + '/runs', { scene_id: 'scene-main' });
  const name = '海报.png';
  const source = path.join(projectDirectory, name);
  const versions = ['#b34444', '#44b344', '#4444b3'].map(color => {
    const canvas = createCanvas(480, 300);
    const context = canvas.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toBuffer('image/png');
  });
  assert.equal(new Set(versions.map(hash)).size, 3);
  assert.equal(versions[0].length, versions[2].length);
  async function deliver(receipt, id, version, filename, bytes) {
    const task = tasks.find(row => row.id === receipt.task_id);
    assert.equal(task.workdir, projectDirectory);
    await writeFile(path.join(projectDirectory, filename), bytes);
    task.endedAt = Date.now();
    details[task.id].steps.push({ kind: 'message', at: task.endedAt, output: '[交付](' + filename + ')' });
    task.status = 'done';
    await page.waitForFunction(([id, version]) => window.workApp.work.snapshot.items.some(row =>
      row.id === id && row.stage === 'review' && row.executions.at(-1)?.deliveryVersion === version),
    [id, version]);
  }
  let receipt = await launch(item.id);
  for (const [index, bytes] of versions.entries()) {
    if (index) receipt = await request('tasks/' + receipt.task_id + '/messages', { message: '修改海报配色' }, 'subagent');
    await deliver(receipt, item.id, index + 1, name, bytes);
    const file = (await request(base)).executions.at(-1).files[0];
    assert.equal(file.source, source);
    assert.equal(file.sha256, hash(bytes));
    assert.equal(await diskHash(file.path), hash(bytes));
    console.log('v' + (index + 1), name, bytes.length, file.sha256);
  }
  const { resultId, files: [file] } = (await request(base)).executions.at(-1);
  await request(base + '/acceptance', { resultId, expectedVersion: 1 });
  const accepted = await request(base);
  assert.equal(accepted.acceptedResultId, resultId);
  assert.equal(accepted.acceptedDeliveryVersion, 3);
  await page.evaluate(async () => {
    const work = window.workApp.work;
    await work.refresh();
    work.openPanel('results');
  });
  const versionButton = id => page.locator('article[data-result-id="' + id + '"] [data-local-file]').first();
  const button = versionButton(resultId);
  const panel = page.getByRole('complementary', { name: '文件预览：' + name });
  const close = async () => {
    await panel.getByRole('button', { name: '关闭文件预览' }).click();
    await panel.waitFor({ state: 'hidden' });
  };
  const capture = label => page.screenshot({ path: path.join(output, 'delivery-' + label + '.png'), animations: 'disabled' });
  const imageHash = () => panel.locator('img[src^="blob:"]').evaluate(async image => {
    await image.decode();
    const bytes = await (await fetch(image.src)).arrayBuffer();
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
  });
  const menu = async label => {
    await button.click({ button: 'right' });
    await page.getByRole('menuitem', { name: label, exact: true }).click();
  };
  const checkRevealed = async expected => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await app.evaluate(() => globalThis.fixtureRevealedLocalFile) === expected) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(await app.evaluate(() => globalThis.fixtureRevealedLocalFile), expected);
    await app.evaluate(() => { globalThis.fixtureRevealedLocalFile = null; });
  };
  await versionButton(accepted.executions[1].resultId).click();
  assert.equal(await imageHash(), hash(versions[1]));
  assert.doesNotMatch(await panel.innerText(), /已验收快照/);
  await close();
  const rows = [];
  for (const state of ['unchanged', 'changed', 'missing']) {
    if (state === 'changed') await writeFile(source, versions[0]);
    if (state === 'missing') await rm(source);
    await button.click();
    if (state === 'missing') {
      const prompt = page.getByRole('dialog', { name: '找不到项目原件' });
      await prompt.waitFor();
      await capture('missing-prompt');
      await prompt.getByRole('button', { name: '使用快照' }).click();
    }
    const preview = await imageHash();
    const notice = await panel.innerText();
    await capture(state);
    const switchToAccepted = panel.getByRole('button', { name: '查看验收快照' });
    const canSwitch = await switchToAccepted.isVisible();
    if (canSwitch && state === 'changed') {
      await switchToAccepted.click();
      await panel.getByText('已验收快照', { exact: true }).waitFor();
      assert.equal(await imageHash(), file.sha256);
      await capture('accepted');
    }
    await close();
    await menu('预览归档快照');
    const archived = await imageHash();
    const archiveNotice = await panel.innerText();
    await close();
    const copied = page.waitForResponse(r => r.url().endsWith('/file-copy') && r.request().method() === 'POST');
    await menu('另存此版到原件目录');
    const response = await copied;
    assert.equal(response.status(), 201);
    const { path: copy } = await response.json();
    assert.equal(copy, path.join(projectDirectory, '海报.v3.png'));
    await checkRevealed(copy);
    const saved = await diskHash(copy);
    await rm(copy); // Each case exercises the same exclusive v3 copy operation.
    const next = await create('取用验收海报 ' + state);
    await request('items/' + next.id + '/automation', { scene_id: 'scene-main', dependsOn: [item.id] });
    const { task_id } = await launch(next.id);
    const brief = tasks.find(row => row.id === task_id).brief;
    assert(!brief.includes(source));
    const paths = brief.split('\n').filter(line => line.endsWith(path.sep + name));
    assert.deepEqual(paths, [file.path]);
    const downstream = await diskHash(paths[0]);
    const snapshot = await diskHash(file.path);
    const original = await diskHash(source).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const row = { state, original, preview, snapshot, archived, saved, downstream, notice, canSwitch, archiveNotice };
    console.log(JSON.stringify(row));
    rows.push(row);
    assert.equal(original, state === 'missing' ? null : hash(versions[state === 'changed' ? 0 : 2]));
    assert.equal(preview, original ?? file.sha256);
    for (const digest of [snapshot, archived, saved, downstream]) assert.equal(digest, file.sha256);
  }
  assert.match(rows[1].notice, /项目原件.*与已验收快照不同/);
  assert(rows[1].canSwitch);
  assert.match(rows[0].notice, /项目原件.*与已验收快照一致/);
  assert.match(rows[2].notice, /已验收快照/);
  for (const row of rows) assert.match(row.archiveNotice, /已验收快照/);
  await writeFile(source, versions[2]);
  await button.click();
  assert.equal(await imageHash(), file.sha256);
  await writeFile(source, versions[0]);
  const refresh = panel.getByRole('button', { name: '刷新', exact: true });
  await refresh.click();
  await panel.getByText(/项目原件.*与已验收快照不同/).waitFor();
  assert.equal(await imageHash(), hash(versions[0]));
  await rm(source);
  await refresh.click();
  await panel.getByRole('alert').waitFor({ state: 'attached' });
  const fallback = panel.getByRole('button', { name: '查看验收快照' });
  assert(await fallback.isVisible(), 'The accepted snapshot must remain reachable after a failed refresh');
  await fallback.click();
  assert.equal(await imageHash(), file.sha256);
  await writeFile(file.path, versions[0]);
  await refresh.click();
  const damaged = page.getByRole('alert').filter({ hasText: '归档文件与验收记录不一致' });
  await damaged.waitFor({ state: 'attached' });
  assert.equal(await page.getByText('已验收快照', { exact: true }).count(), 0);
  assert.equal(await page.locator('.file-preview-image img').count(), 0);
  await writeFile(file.path, versions[2]);
  await page.getByRole('button', { name: '重试读取', exact: true }).click();
  await panel.getByText('已验收快照', { exact: true }).waitFor();
  assert.equal(await imageHash(), file.sha256);
  await close();
  console.log('PASS delivery preview, snapshot, copy and downstream bytes');

  const checksums = await create('交付校验清单');
  const manifest = 'SHA256SUMS';
  const text = file.sha256 + '  ' + name;
  await deliver(await launch(checksums.id), checksums.id, 1, manifest, text);
  const checksumRun = (await request('items/' + checksums.id)).executions.at(-1);
  await request('items/' + checksums.id + '/acceptance', { resultId: checksumRun.resultId, expectedVersion: 1 });
  await page.evaluate(() => window.workApp.work.refresh());
  await versionButton(checksumRun.resultId).click();
  const checksumPanel = page.getByRole('complementary', { name: '文件预览：' + manifest });
  await checksumPanel.getByText(/项目原件.*与已验收快照一致/).waitFor();
  assert.equal(await checksumPanel.locator('pre').textContent(), text);
  const reveal = checksumPanel.getByRole('button', { name: '打开所在文件夹' });
  await reveal.click();
  await checkRevealed(checksumRun.files[0].source);
  await checksumPanel.getByRole('button', { name: '查看验收快照' }).click();
  await checksumPanel.getByText('已验收快照', { exact: true }).waitFor();
  assert.equal(await checksumPanel.locator('pre').textContent(), text);
  await reveal.click();
  await checkRevealed(checksumRun.files[0].path);
  await checksumPanel.getByRole('button', { name: '关闭文件预览' }).click();
  await checksumPanel.waitFor({ state: 'hidden' });
  console.log('PASS Work checksum preview and reveal for original and snapshot');

  await checkReportLinks({ page, projectDirectory, tasks, details, request, create, launch, versionButton, capture });
  await checkNestedLinks({ page, projectDirectory, tasks, details, request, create, launch, versionButton });

  const html = await create('海报展示页');
  const document = '<!--' + ' '.repeat(3 * 1024 * 1024) + '--><h1>展览</h1><img src="海报.png" alt="海报">';
  await writeFile(source, versions[2]);
  await deliver(await launch(html.id), html.id, 1, 'index.html', document);
  const pageId = (await request('items/' + html.id)).executions.at(-1).resultId;
  await request('items/' + html.id + '/acceptance', { resultId: pageId, expectedVersion: 1 });
  await page.evaluate(() => window.workApp.work.refresh());
  await versionButton(pageId).click();
  const htmlPanel = page.getByRole('complementary', { name: '文件预览：index.html' });
  const frame = htmlPanel.frameLocator('iframe');
  await htmlPanel.getByText(/项目原件.*与已验收快照一致/).waitFor();
  const imageWidth = () => frame.getByRole('img', { name: '海报' }).evaluate(async image => {
    await image.decode();
    return image.naturalWidth;
  });
  assert.equal(await imageWidth(), 480);
  await writeFile(path.join(projectDirectory, 'index.html'), document.replace('展览', '新展'));
  await htmlPanel.getByRole('button', { name: '刷新', exact: true }).click();
  await htmlPanel.getByText(/项目原件.*与已验收快照不同/).waitFor();
  await frame.getByRole('heading', { name: '新展' }).waitFor();
  assert.equal(await imageWidth(), 480);
  await capture('sibling');
  await htmlPanel.getByRole('button', { name: '查看验收快照' }).click();
  await frame.getByRole('heading', { name: '展览' }).waitFor();
  assert.equal(await frame.locator('img').evaluate(image => image.naturalWidth), 0);
  console.log('PASS accepted HTML loads the project sibling on open and changed refresh; the snapshot stays isolated');

  const previewUrl = () => htmlPanel.locator('iframe').getAttribute('src');
  const checkCache = async (label, live, closed) => {
    const actual = await app.evaluate(async (_, urls) => {
      const files = globalThis.deliveryPreviews;
      const documents = [...files.documents].map(([id, doc]) => [id, doc.source.size]);
      const status = await Promise.all(urls.map(async url => (await files.resource(new Request(url))).status));
      return { documents, status };
    }, [...live, ...closed]);
    console.log('HTML cache', label, JSON.stringify(actual));
    assert.deepEqual(actual.documents, live.map(url => [new URL(url).pathname.split('/')[1], Buffer.byteLength(pages)]));
    assert.deepEqual(actual.status, [...live.map(() => 200), ...closed.map(() => 404)]);
  };
  const pages = '<h1>Accepted</h1><a href="alias.html">Self</a><a href="details.html">More</a>';
  const archived = await previewUrl();
  await htmlPanel.getByRole('button', { name: '关闭文件预览' }).click();
  await htmlPanel.waitFor({ state: 'hidden' });
  await checkCache('close', [], [archived]);
  const multi = await create('多页报告');
  await deliver(await launch(multi.id), multi.id, 1, 'index.html', pages);
  const run = (await request('items/' + multi.id)).executions.at(-1);
  assert.deepEqual(run.files.map(row => row.name), ['index.html']);
  const original = run.files[0].source;
  await link(original, path.join(projectDirectory, 'alias.html'));
  await writeFile(path.join(projectDirectory, 'details.html'), '<h1>Details</h1><img src="index.html">');
  await request('items/' + multi.id + '/acceptance', { resultId: run.resultId, expectedVersion: 1 });
  await page.evaluate(() => window.workApp.work.refresh());
  await versionButton(run.resultId).click();
  await frame.getByRole('heading', { name: 'Accepted' }).waitFor();
  const initial = await previewUrl();
  await writeFile(original, pages.replace('Accepted', 'Modified'));
  const follow = async (name, relative, heading) => {
    const url = new URL(relative, await previewUrl()).href;
    const navigated = page.waitForEvent('framenavigated', { predicate: f => f.url() === url });
    await frame.getByRole('link', { name }).click();
    await navigated;
    await frame.getByRole('heading', { name: heading }).waitFor();
  };
  await follow('Self', 'alias.html', 'Accepted');
  assert.match(await htmlPanel.innerText(), /与已验收快照一致/);
  await capture('alias-html');
  await follow('More', 'details.html', 'Details');
  assert.doesNotMatch(await htmlPanel.innerText(), /验收快照|无法核对/);
  await capture('other-html');
  await htmlPanel.getByRole('radio', { name: '源码' }).click();
  assert.equal(await htmlPanel.locator('pre').textContent(), pages);
  assert.match(await htmlPanel.innerText(), /与已验收快照一致/);
  await htmlPanel.getByRole('radio', { name: '预览' }).click();
  await frame.getByRole('heading', { name: 'Accepted' }).waitFor();
  await htmlPanel.getByRole('button', { name: '刷新', exact: true }).click();
  await frame.getByRole('heading', { name: 'Modified' }).waitFor();
  assert.match(await htmlPanel.innerText(), /与已验收快照不同/);
  const current = await previewUrl();
  await checkCache('refresh', [current], [initial]);
  await follow('More', 'details.html', 'Details');
  assert.doesNotMatch(await htmlPanel.innerText(), /验收快照|无法核对/);
  const peer = await app.evaluate(async ({ BrowserWindow }, file) => {
    const window = new BrowserWindow({ show: false });
    await window.loadURL('about:blank');
    const { id, url } = await globalThis.deliveryPreviews.preview(file, true, window.webContents);
    return { windowId: window.id, id, url };
  }, original);
  await page.evaluate(id => window.beings.releaseLocalFilePreview(id), peer.id);
  await checkCache('cross-window release', [current, peer.url], [initial]);
  const reopened = await app.evaluate(async ({ BrowserWindow }, { windowId, original }) => {
    const window = BrowserWindow.fromId(windowId);
    const ready = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    window.reload();
    await ready;
    return (await globalThis.deliveryPreviews.preview(original, true, window.webContents)).url;
  }, { windowId: peer.windowId, original });
  await checkCache('window reload', [current, reopened], [initial, peer.url]);
  await page.reload();
  await page.waitForFunction(() => window.workApp?.work.snapshot?.items);
  assert.equal(await htmlPanel.count(), 0);
  await checkCache('page reload', [reopened], [initial, current, peer.url]);
  await app.evaluate(({ BrowserWindow }, id) => {
    const peer = BrowserWindow.fromId(id);
    const retired = new Promise(resolve => peer.webContents.once('destroyed', () => resolve()));
    peer.destroy();
    return retired;
  }, peer.windowId);
  await checkCache('window destroyed', [], [initial, current, peer.url, reopened]);
  console.log('PASS HTML alias, other document, source, refresh, reload and window isolation');
}

async function checkReportLinks({ page, projectDirectory, tasks, details, request, create, launch, versionButton, capture }) {
  // Two sources share the same immutable file. Only the second source changes.
  const pair = await create('两份同名报告');
  const pairReceipt = await launch(pair.id);
  const pairTask = tasks.find(row => row.id === pairReceipt.task_id);
  const reports = ['one', 'two', 'ref'].map(dir => path.join(projectDirectory, dir, 'report.md'));
  for (const report of reports) {
    await mkdir(path.dirname(report), { recursive: true });
    await writeFile(report, report === reports[2] ? 'REFERENCE' : 'VERSION A');
  }
  pairTask.endedAt = Date.now();
  details[pairTask.id].steps.push({
    kind: 'message', at: pairTask.endedAt,
    output: '本轮交付：[第一份](one/report.md)、[第二份](./two/report.md)。参考：[另一份](ref/report.md)。位置：`two/report.md`',
  });
  pairTask.status = 'done';
  await page.waitForFunction(id => window.workApp.work.snapshot.items.some(row =>
    row.id === id && row.stage === 'review'), pair.id);
  const run = (await request('items/' + pair.id)).executions.at(-1);
  assert.deepEqual(run.files.map(file => file.source), reports.slice(0, 2));
  assert.equal(run.files[0].path, run.files[1].path);
  await request('items/' + pair.id + '/acceptance', { resultId: run.resultId, expectedVersion: 1 });
  await writeFile(reports[1], 'VERSION B');
  await page.evaluate(() => window.workApp.work.refresh());
  await versionButton(run.resultId).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '查看所属成果', exact: true }).click();
  const detail = page.locator('[data-work-scroll="result-detail"]');
  await detail.getByRole('heading', { name: pair.title }).waitFor();
  const paths = list => list.evaluateAll(nodes => nodes.map(node => node.dataset.localFile));
  const cards = detail.locator('section [data-local-file]');
  const body = detail.locator('.chat-local-file-card button');
  await body.last().waitFor();
  assert.deepEqual(await paths(cards), reports.slice(0, 2));
  const listed = page.locator('article[data-result-id="' + run.resultId + '"] [data-local-file]');
  assert.deepEqual(await paths(listed), reports.slice(0, 2));
  await capture('same-name');
  const reportPanel = page.getByRole('complementary', { name: /文件预览：report\.md/i });
  const closeReport = async () => {
    await reportPanel.getByRole('button', { name: '关闭文件预览' }).click();
    await reportPanel.waitFor({ state: 'hidden' });
  };
  for (const [kind, target] of [['card', cards.nth(1)], ['link', body.nth(1)], ['code', detail.locator('code button')]]) {
    const response = page.waitForResponse(r => r.url().endsWith('/results/' + encodeURIComponent(run.resultId) + '/files/1'));
    await target.click();
    await reportPanel.getByText('VERSION B').waitFor();
    assert.match(await reportPanel.innerText(), /与已验收快照不同/);
    assert.equal((await (await response).json()).acceptedSha256, hash('VERSION A'));
    await reportPanel.getByRole('button', { name: '查看验收快照' }).click();
    await reportPanel.getByText('VERSION A').waitFor();
    console.log('PASS', kind, 'GET /files/1, original B differs, switched to accepted A');
    await closeReport();
  }
  // The selected card binds a specific delivery even if realpath now differs.
  const checkBoundCard = async label => {
    await cards.nth(1).click();
    await reportPanel.getByText('VERSION B').waitFor();
    assert.match(await reportPanel.innerText(), /与已验收快照不同/, label);
    await writeFile(reports[1], 'VERSION C');
    await reportPanel.getByRole('button', { name: '刷新', exact: true }).click();
    await reportPanel.getByText('VERSION C').waitFor();
    assert.match(await reportPanel.innerText(), /与已验收快照不同/, label);
    await reportPanel.getByRole('button', { name: '查看验收快照' }).click();
    await reportPanel.getByText('VERSION A').waitFor();
    await closeReport();
    await writeFile(reports[1], 'VERSION B');
    console.log('PASS', label, 'compares current bytes on open and refresh and switches to the selected snapshot');
  };
  const folder = path.dirname(reports[1]);
  const upper = path.join(folder, 'report.MD');
  await rename(reports[1], upper);
  if (await stat(reports[1]).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  })) await checkBoundCard('case-only rename');
  else console.log('SKIP case-only rename on case-sensitive volume');
  await rename(upper, reports[1]);
  const replacement = path.join(projectDirectory, 'replacement');
  await rename(folder, replacement);
  await symlink(replacement, folder, process.platform === 'win32' ? 'junction' : 'dir');
  await checkBoundCard('symlink replacement');
  await rm(folder);
  await rename(replacement, folder);

  await body.first().click();
  await reportPanel.getByText(/与已验收快照一致/).waitFor();
  await closeReport();
  await body.last().click();
  await reportPanel.getByText('REFERENCE').waitFor();
  assert.doesNotMatch(await reportPanel.innerText(), /验收快照|无法核对/);
  await capture('reference-only');
  await closeReport();
  await rm(reports[1]);
  const missingReport = page.getByRole('dialog', { name: '找不到项目原件' });
  await body.nth(1).click();
  await missingReport.getByRole('button', { name: '取消' }).click();
  await missingReport.waitFor({ state: 'hidden' });
  assert.equal(await reportPanel.count(), 0);
  await body.nth(1).click();
  await missingReport.getByRole('button', { name: '使用快照' }).click();
  await reportPanel.getByText('VERSION A').waitFor();
  await reportPanel.getByText('已验收快照', { exact: true }).waitFor();
  await closeReport();
  await page.getByRole('button', { name: /^(返回成果列表|关闭成果详情)$/ }).click();
  console.log('PASS two delivered paths, same-name reference stays separate, missing body link cancels or opens A');

  const alias = path.join(projectDirectory, 'linked');
  const linkTo = report => symlink(path.dirname(report), alias, process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(reports[1], 'VERSION A');
  await linkTo(reports[1]);
  const linked = await create('报告别名');
  const receipt = await launch(linked.id);
  const task = tasks.find(row => row.id === receipt.task_id);
  task.endedAt = Date.now();
  details[task.id].steps.push({
    kind: 'message', at: task.endedAt,
    output: '本轮交付：[报告](linked/report.md)。位置：`linked/report.md`',
  });
  task.status = 'done';
  await page.waitForFunction(id => window.workApp.work.snapshot.items.some(row =>
    row.id === id && row.stage === 'review'), linked.id);
  const linkedRun = (await request('items/' + linked.id)).executions.at(-1);
  assert.deepEqual(linkedRun.files.map(file => file.source), [reports[1]]);
  await request('items/' + linked.id + '/acceptance', { resultId: linkedRun.resultId, expectedVersion: 1 });
  await writeFile(reports[1], 'VERSION B');
  await page.evaluate(async id => {
    const work = window.workApp.work;
    await work.refresh();
    work.results.selectedId = id;
    work.changed();
  }, linkedRun.resultId);
  await detail.getByRole('heading', { name: linked.title }).waitFor();
  assert.deepEqual(await paths(cards), [reports[1]]);
  for (const target of [cards, body, detail.locator('code button')]) {
    const response = page.waitForResponse(r => r.url().endsWith('/results/' + encodeURIComponent(linkedRun.resultId) + '/files/0'));
    await target.click();
    await reportPanel.getByText('VERSION B').waitFor();
    assert.match(await reportPanel.innerText(), /与已验收快照不同/);
    assert.equal((await (await response).json()).acceptedSha256, hash('VERSION A'));
    await reportPanel.getByRole('button', { name: '查看验收快照' }).click();
    await reportPanel.getByText('VERSION A').waitFor();
    await closeReport();
  }
  await body.click();
  await reportPanel.getByText('VERSION B').waitFor();
  await rm(alias);
  await linkTo(reports[2]);
  await reportPanel.getByRole('button', { name: '刷新', exact: true }).click();
  await reportPanel.getByText('REFERENCE').waitFor();
  assert.doesNotMatch(await reportPanel.innerText(), /验收快照|无法核对/);
  await capture('alias-retargeted');
  await closeReport();
  await rm(alias);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await detail.getByRole('button', { name: '查看文件问题：report.md' }).click();
  await reportPanel.getByRole('alert').waitFor({ state: 'attached' });
  await linkTo(reports[1]);
  await reportPanel.getByRole('button', { name: '刷新', exact: true }).click();
  await reportPanel.getByText('VERSION B').waitFor();
  assert.match(await reportPanel.innerText(), /与已验收快照不同/);
  await closeReport();
  await page.getByRole('button', { name: /^(返回成果列表|关闭成果详情)$/ }).click();
  console.log('PASS card, alias link and inline code GET /files/0; refresh checks retargeted and restored aliases');
}

async function checkNestedLinks({ page, projectDirectory, tasks, details, request, create, launch, versionButton }) {
  const item = await create('说明文档和数据');
  const receipt = await launch(item.id);
  const task = tasks.find(row => row.id === receipt.task_id);
  const dir = path.join(projectDirectory, 'docs');
  const csv = path.join(projectDirectory, 'data.csv');
  await mkdir(dir);
  await writeFile(path.join(dir, 'readme.md'), '[数据](../data.csv)\n\n[参考](data.csv)');
  await writeFile(csv, 'count\n37\n');
  await writeFile(path.join(dir, 'data.csv'), 'count\n12\n');
  task.endedAt = Date.now();
  details[task.id].steps.push({
    kind: 'message', at: task.endedAt, output: '本轮交付：[说明](docs/readme.md)、[数据](data.csv)。',
  });
  task.status = 'done';
  await page.waitForFunction(id => window.workApp.work.snapshot.items.some(row =>
    row.id === id && row.stage === 'review'), item.id);
  const run = (await request('items/' + item.id)).executions.at(-1);
  assert.deepEqual(run.files.map(file => file.name), ['readme.md', 'data.csv']);
  await request('items/' + item.id + '/acceptance', { resultId: run.resultId, expectedVersion: 1 });
  await writeFile(csv, 'count\n99\n');
  await page.evaluate(() => window.workApp.work.refresh());
  const md = page.getByRole('complementary', { name: '文件预览：readme.md' });
  const data = page.getByRole('complementary', { name: '文件预览：data.csv' });
  const close = async () => {
    await data.getByRole('button', { name: '关闭文件预览' }).click();
    await data.waitFor({ state: 'hidden' });
  };
  await versionButton(run.resultId).click();
  await md.locator('[data-local-file]').first().click();
  await data.getByText('99', { exact: true }).waitFor();
  assert.match(await data.innerText(), /与已验收快照不同/);
  await data.getByRole('button', { name: '查看验收快照' }).click();
  await data.getByText('37', { exact: true }).waitFor();
  await close();
  await versionButton(run.resultId).click();
  await md.locator('[data-local-file]').nth(1).click();
  await data.getByText('12', { exact: true }).waitFor();
  assert.doesNotMatch(await data.innerText(), /验收快照|无法核对/);
  await close();
  await versionButton(run.resultId).click();
  await md.getByRole('button', { name: '查看验收快照' }).click();
  await md.getByText('已验收快照', { exact: true }).waitFor();
  assert.equal(await md.locator('[data-local-file]').count(), 0);
  assert.equal(await md.getByRole('button', { name: '参考' }).count(), 0);
  await md.getByRole('button', { name: '数据' }).click();
  await data.getByText('37', { exact: true }).waitFor();
  await data.getByText('已验收快照', { exact: true }).waitFor();
  await close();
  console.log('PASS Markdown original compares only declared siblings, snapshot opens only archived siblings');
}
