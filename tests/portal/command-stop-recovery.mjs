import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { clickWhenPointerReady } from '../support/desktop.mjs';

export async function verifyCommandStopRecovery({ page, directory, commands, list }) {
  // Inject a real settings-write failure in this test's disposable profile.
  const configFile = path.join(directory, 'profile', 'connection.json');
  const backup = configFile + '.before-stop';
  await rename(configFile, backup);
  try {
    await mkdir(configFile);
    try {
      await commands(false);
      assert(!(await list()).includes('portal_exec'));
      assert.equal((await page.evaluate(() => window.beings.snapshot())).commandSavePending, true);
    } finally {
      await rmdir(configFile);
    }
  } finally {
    await rename(backup, configFile);
  }
  await page.locator('#options-trigger').click();
  await clickWhenPointerReady(page, page.locator('#client-settings-button'));
  await page.locator('#settings-tab-permissions').click();
  const permissions = page.locator('#settings-panel-permissions');
  await permissions.getByText(/命令已关闭，但设置未保存/).waitFor();
  assert.equal(await permissions.locator('#exec-input').isChecked(), false);
  await permissions.getByRole('button', { name: '重新保存' }).click();
  await permissions.getByText(/命令已关闭，但设置未保存/).waitFor({ state: 'detached' });
  assert.equal(JSON.parse(await readFile(configFile, 'utf8')).settings.allowExec, false);
  assert(!(await list()).includes('portal_exec'));
  await page.locator('#close-client-settings').click();
  console.log('PASS live command stop retained after settings write failure and saved on retry');
}
