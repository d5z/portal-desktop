export async function setThingsSplit(page, open) {
  const chat = page.locator('#chat-view');
  if ((await chat.getAttribute('data-open')) === String(open)) return;
  await page.getByRole('button', { name: '更多工作操作', exact: true }).click();
  await page.getByRole('menu', { name: '更多工作操作', exact: true })
    .getByRole('menuitem', { name: open ? '并排显示对话' : '收起并排对话', exact: true }).click();
  await page.locator(`#chat-view[data-open="${open}"]`).waitFor({ state: 'attached' });
}

export async function discussThingsTask(page) {
  await page.getByRole('region', { name: '任务详情', exact: true })
    .getByRole('button', { name: '更多任务操作', exact: true }).click();
  await page.getByRole('dialog', { name: '更多任务操作', exact: true })
    .getByRole('button', { name: '和 Being 一起处理', exact: true }).click();
}
