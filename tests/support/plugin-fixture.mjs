import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import board from './plugin-manifest.json' with { type: 'json' };

export async function writePluginFixture(root, manifest = board) {
  const directory = path.join(root, 'plugin-fixture');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'desktop.plugin.json'), JSON.stringify(manifest));
  await writeFile(path.join(directory, manifest.entry), '<!doctype html><input>');
  return directory;
}

export async function selectPluginFixture(app, root, manifest) {
  const directory = await writePluginFixture(root, manifest);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, directory);
}

// The Portal fixture completes runs before the host's next collection pass.
export async function waitForPluginResult(page, id) {
  const frame = page.frameLocator('iframe.plugin-frame').locator('input');
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const result = await frame.evaluate(async (_, id) =>
      (await grove.work.results.list()).entries.find(row => row.id === id), id);
    if (result) return result;
    await delay(100);
  }
  throw new Error('Missing archived plugin result ' + id);
}
