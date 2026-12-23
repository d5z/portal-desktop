import assert from 'node:assert/strict';

export async function verifyTaskReads({ page, chat, call, promptCount }) {
  const saveGoal = (title, id) =>
    page.evaluate(
      async ({ title, id }) => {
        const { settings } = await window.beings.snapshot();
        const response = await fetch('beings://desktop/api/work/goals' + (id ? '/' + id : ''), {
          method: id ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': settings.endpoint },
          body: JSON.stringify({ title, outcome: '', acceptanceCriteria: [], status: 'active' }),
        });
        if (!response.ok) throw Error(await response.text());
        return response.json();
      },
      { title, id },
    );
  const first = await saveGoal('第一项计划');
  const second = await saveGoal('另一项计划');
  const dialog = page.locator('#tool-approval-dialog[open]');
  const read = (meta, id = first.id) =>
    call('', 'portal_work', { operation: 'goal.get', id }, meta);
  const answer = async (reply, text, allow, screenshot) => {
    await Promise.race([
      dialog.waitFor(),
      reply.then((result) => assert.fail(JSON.stringify(result))),
    ]);
    const card = await dialog.innerText();
    assert(card.includes(text), card);
    assert.equal(await dialog.locator('footer').getByRole('combobox', { name: '访问模式' }).inputValue(), 'standard');
    assert.match(card, /此任务内可重复相同操作/);
    assert(await dialog.locator('[data-approval-action=allow-options]').isVisible());
    if (screenshot) await page.screenshot({ path: 'test-results/' + screenshot + '.png' });
    await dialog.getByRole('button', { name: allow ? '此任务内允许' : '拒绝', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    return reply;
  };
  const withoutPrompt = async (reply) => {
    const count = promptCount();
    const result = await reply;
    assert.equal(promptCount(), count);
    return result;
  };
  await chat.step(page, '检查目标并复核最新进度', async (meta) => {
    const result = await withoutPrompt(read(meta));
    assert.match(JSON.stringify(result), /第一项计划/);
    await saveGoal('计划已更新', first.id);
    const recheck = await withoutPrompt(read({ ...meta, portal_step: 'recheck' }));
    assert.match(JSON.stringify(recheck), /计划已更新/);
    assert.match(JSON.stringify(await withoutPrompt(read(meta, second.id))), /另一项计划/);
    assert.match(JSON.stringify(await withoutPrompt(read(meta))), /计划已更新/);
    const pageArgs = { url: 'https://docs.example/summary?part=1', max_chars: 2048 };
    const fetchPage = () => call('', 'portal_web_fetch', pageArgs, meta);
    assert.equal(
      (await answer(fetchPage(), pageArgs.url, false, 'task-read-page')).result.isError,
      true,
    );
    assert.equal((await withoutPrompt(fetchPage())).result.isError, true);
    const local = await withoutPrompt(read({ scene_id: meta.scene_id }));
    assert.match(JSON.stringify(local), /计划已更新/);
  });
  await chat.step(page, '检查目标并复核最新进度', async (meta) => {
    assert.match(JSON.stringify(await withoutPrompt(read(meta))), /计划已更新/);
    assert.match(
      JSON.stringify(await withoutPrompt(read(meta, second.id))),
      /另一项计划/,
    );
  });
  console.log(
    'PASS scoped reads: fresh Work data, changed object, public URL denial, manual association and new submission',
  );
}
