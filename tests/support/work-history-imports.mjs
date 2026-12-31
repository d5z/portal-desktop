import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export async function seedHistory(root) {
  const project = path.join(root, '展览手册');
  const gemini = path.join(root, '.gemini', 'tmp', 'guide');
  const claude = path.join(root, '.claude', 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'));
  const agy = path.join(root, '.gemini', 'antigravity-cli');
  const id = randomUUID();
  const logs = path.join(agy, 'brain', id, '.system_generated', 'logs');
  for (const directory of [project, claude, logs, path.join(gemini, 'chats')])
    await mkdir(directory, { recursive: true });
  const timestamp = '2026-12-18T10:00:00Z';
  const sessionId = randomUUID();
  await writeFile(
    path.join(claude, sessionId + '.jsonl'),
    [
      {
        type: 'user',
        uuid: 'question',
        sessionId,
        cwd: project,
        timestamp,
        message: { role: 'user', content: '核对展览日期' },
      },
      {
        type: 'assistant',
        uuid: 'answer',
        parentUuid: 'question',
        sessionId,
        cwd: project,
        timestamp,
        message: { role: 'assistant', content: [{ type: 'text', text: '开放时间已经核对。' }] },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  );
  await writeFile(path.join(gemini, '.project_root'), project);
  await writeFile(
    path.join(gemini, 'chats', 'session-2026-12-18T10-00-' + id.slice(0, 8) + '.json'),
    JSON.stringify({
      sessionId: id,
      startTime: timestamp,
      lastUpdated: timestamp,
      messages: [
        { id: 'q', type: 'user', content: '排版场馆地图', timestamp },
        { id: 'a', type: 'gemini', content: '地图已排版。', timestamp },
      ],
    }),
  );
  const db = new DatabaseSync(path.join(agy, 'conversation_summaries.db'));
  try {
    db.exec(
      'CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, last_modified_time TEXT, workspace_uris TEXT)',
    );
    db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?)').run(
      id,
      '整理参观路线',
      timestamp,
      JSON.stringify([pathToFileURL(project).href]),
    );
  } finally {
    db.close();
  }
  await writeFile(
    path.join(logs, 'transcript.jsonl'),
    [
      {
        step_index: 0,
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: timestamp,
        content: '<USER_REQUEST>整理参观路线</USER_REQUEST>',
      },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: timestamp,
        content: '建议从东门进入。',
      },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n'),
  );
}

export async function runHistoryImports(page, output) {
  const open = async () => {
    await page.evaluate(() => window.workApp.work.openImports());
    await picker.waitFor();
  };
  const picker = page.getByRole('region', {
    name: /^(选择导入项目和会话|Select projects and sessions to import)$/,
  });
  const source = picker.getByLabel('导入来源');
  await open();
  assert.deepEqual(
    await source.locator('option').evaluateAll((rows) => rows.map((row) => row.value)),
    ['all', 'codex', 'deepseek', 'claude', 'agv', 'gemini'],
  );
  const expected = [
    ['agv', '整理参观路线', '建议从东门进入。'],
    ['claude', '核对展览日期', '开放时间已经核对。'],
    ['gemini', '排版场馆地图', '地图已排版。'],
  ];
  for (const [agent, title] of expected) {
    await source.selectOption(agent);
    await picker.getByLabel(title, { exact: false }).check();
    assert.equal(await picker.getByText('展览手册', { exact: true }).count(), 1);
  }
  await source.selectOption('all');
  await picker.getByRole('button', { name: '刷新清单' }).click();
  await page.waitForFunction(() => !window.workApp.work.importLoading);
  assert.equal(await picker.getByText(/未安装/).count(), 0);
  assert.equal(await picker.getByText('展览手册', { exact: true }).count(), 1);
  await picker.getByText('已选择 1 个项目、3 个会话').waitFor();
  await picker.getByText('3 个项目 · 6 个会话').waitFor();
  for (const [, title] of expected)
    assert(await picker.getByLabel(title, { exact: false }).isChecked());
  await page.setViewportSize({ width: 1280, height: 916 });
  await picker.screenshot({
    path: path.join(output, 'history-imports.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await page.setViewportSize({ width: 620, height: 740 });
  assert(
    await picker
      .locator('label')
      .evaluateAll((labels) => labels.every((el) => el.scrollWidth <= el.clientWidth)),
  );
  await source.selectOption('agv');
  assert(await picker.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await picker.screenshot({
    path: path.join(output, 'history-narrow.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await source.selectOption('all');
  await page.setViewportSize({ width: 1280, height: 850 });
  await picker.getByRole('button', { name: '同步所选内容' }).click();
  await picker.waitFor({ state: 'hidden' });
  await page.reload();
  await page.waitForFunction(() => window.workApp?.work.snapshot?.importedTaskIds?.length === 3);
  const projects = await page.evaluate(() =>
    window.workApp.work.snapshot.projects.filter((row) => row.name === '展览手册'),
  );
  assert.equal(projects.length, 1);
  for (const [agent, , answer] of expected) {
    const project = await page.evaluate((agent) => {
      const work = window.workApp.work;
      const session = work.snapshot.tasks.find((row) => row.executor === agent);
      work.select(session.id);
      return session.projectId;
    }, agent);
    assert.equal(project, projects[0].id);
    await page.getByText(answer, { exact: true }).first().waitFor();
    if (agent !== 'gemini') {
      assert.equal(await page.locator('#work-message').count(), 0);
      await page.getByText('此本地会话仅供查看，请在原智能体中继续。').waitFor();
    }
  }
  console.log(
    'PASS five import sources, refresh, merged project, selected native histories and read-only sessions after reload',
  );

  const imported = () => page.evaluate(() => window.workApp.work.snapshot.importedTaskIds);
  const writes = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && /\/api\/(work|subagent)\//.test(request.url()))
      writes.push([request.method(), request.url(), request.postDataJSON()]);
  });
  for (const language of ['zh', 'en']) {
    const zh = language === 'zh';
    const capture = (step) =>
      page.screenshot({
        path: path.join(output, `remove-${language}-${step}.png`),
        animations: 'disabled',
        scale: 'css',
      });
    await page.evaluate((language) => {
      window.workApp.toast('');
      window.switchLanguage(language);
      window.workApp.work.openPanel('sessions', '', false, '');
    }, language);
    const before = await imported();
    const session = page.locator('[data-work-session]').filter({ hasText: '核对展览日期' });
    const id = await session.getAttribute('data-work-session');
    assert(before.includes(id));
    const action = page.getByRole('menuitem', {
      name: zh ? '移除导入会话' : 'Remove imported session',
      exact: true,
    });
    const dialog = page.getByRole('dialog', {
      name: zh ? '移除导入会话？' : 'Remove imported session?',
      exact: true,
    });
    const confirm = dialog.getByRole('button', {
      name: zh ? '移除会话' : 'Remove session',
      exact: true,
    });
    const result = page.getByText(
      zh ? '已从本机的「事项」中移除会话。' : 'Session removed from Work on this device.',
      { exact: true },
    );
    await page.locator('[data-work-session="sub_report"]').click({ button: 'right' });
    await page.getByRole('menu').waitFor();
    assert.equal(await action.count(), 0);
    await page.keyboard.press('Escape');

    writes.length = 0;
    await session.click({ button: 'right' });
    await action.waitFor();
    await capture('list');
    await action.click();
    await confirm.waitFor();
    await dialog.getByRole('button', { name: zh ? '取消' : 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert(await session.isVisible());
    assert.deepEqual(await imported(), before);
    assert.deepEqual(writes, []);
    assert.equal(await result.isVisible(), false);
    await capture('cancel');

    await session.click();
    await page
      .getByRole('button', { name: zh ? '当前会话操作' : 'Current session actions', exact: true })
      .click();
    await action.waitFor();
    await capture('detail');
    await action.click();
    const description = await dialog.locator('p').innerText();
    assert.match(
      description,
      zh
        ? /核对展览日期.*本机.*原始会话和文件会保留.*导入 \/ 同步/
        : /核对展览日期.*this device.*original session and files will be kept.*Import \/ Sync/,
    );
    assert.doesNotMatch(await dialog.innerText(), /删除|任务|delete|task/i);
    await capture('confirm');
    await confirm.click();
    await dialog.waitFor({ state: 'hidden' });
    await result.waitFor();
    const message = await result.innerText();
    await session.waitFor({ state: 'detached' });
    assert.deepEqual(writes, [
      ['PATCH', 'beings://desktop/api/work/imports', { remove: { projectIds: [], taskIds: [id] } }],
    ]);
    await capture('result');
    console.log('PASS', language, 'cancel without writes, then', JSON.stringify(writes), message);

    await page.reload();
    await page.waitForFunction(() => !!window.workApp?.work.snapshot);
    assert.deepEqual(
      await imported(),
      before.filter((value) => value !== id),
    );
    await page.evaluate((language) => window.switchLanguage(language), language);
    await open();
    const choice = picker.getByLabel('核对展览日期', { exact: false });
    assert.equal(await choice.isChecked(), false);
    await capture('reimport');
    await choice.check();
    await picker.getByRole('button', { name: zh ? '同步所选内容' : 'Sync selected' }).click();
    await picker.waitFor({ state: 'hidden' });
    assert.deepEqual(new Set(await imported()), new Set(before));
  }
  console.log('PASS selected sessions persisted across reload and could be imported again');
}
