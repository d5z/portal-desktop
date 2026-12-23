import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Windows reads, edits and captures only an isolated target behind an isolated occluder', {
  skip: process.platform !== 'win32', timeout: 45000,
}, async () => {
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-computer-windows-'));
  const fixture = spawn(shell, ['-NoProfile', '-NonInteractive', '-STA', '-File', path.resolve('tests/computer/windows-fixture.ps1')], { windowsHide: true });
  const driver = spawn(shell, ['-NoProfile', '-NonInteractive', '-File', path.resolve('scripts/portal-computer/windows.ps1')], { windowsHide: true });
  let occluder;
  const pending = new Map();
  let sequence = 0;
  const lines = createInterface({ input: driver.stdout });
  lines.on('line', line => {
    const response = JSON.parse(line);
    const call = pending.get(response.id);
    if (!call) return;
    pending.delete(response.id);
    response.error ? call.reject(new Error(response.error.code + ': ' + response.error.message)) : call.resolve(response.result);
  });
  const call = (operation, input = {}) => new Promise((resolve, reject) => {
    const id = ++sequence; pending.set(id, { resolve, reject });
    driver.stdin.write(JSON.stringify({ id, operation, input }) + '\n');
  });
  try {
    const [ready] = await once(createInterface({ input: fixture.stdout }), 'line');
    const target = JSON.parse(ready);
    occluder = spawn(shell, ['-NoProfile', '-NonInteractive', '-STA', '-File', path.resolve('tests/computer/windows-fixture.ps1'), '-Occluder'], { windowsHide: true });
    const [covered] = await once(createInterface({ input: occluder.stdout }), 'line');
    const second = JSON.parse(covered);
    const status = await call('computer.status');
    assert.equal(status.available, true);
    assert.equal(status.supportsScreenshot, true);
    const input = { app: 'pid:' + target.pid, window_id: target.window_id };
    const windows = (await call('computer.windows', { app: input.app })).windows;
    assert.ok(windows.some(item => item.id === target.window_id && !item.isMinimized && item.enabled));
    const page = await call('computer.observe', { ...input, query: 'fixture', max_elements: 1 });
    assert.equal(page.snapshot.elements.length, 1);
    assert.equal(page.snapshot.elements[0].enabled, true);
    assert.equal(page.snapshot.allMatchesEnabled, false);
    const match = await call('computer.observe', { ...input, query: 'Apply fixture' });
    const matchedButton = match.snapshot.elements.find(element => element.name === 'Apply fixture');
    const root = matchedButton.ancestors.find(item => item.name === 'Portal Computer isolated Windows fixture');
    assert.ok(root);
    const fromAncestor = await call('computer.observe', { snapshot_id: match.snapshot.id, element: root.index });
    assert.ok(fromAncestor.snapshot.elements.some(element => element.name === 'Apply fixture'));
    let result = await call('computer.observe', input);
    assert.ok(!JSON.stringify(result).includes('DO_NOT_EXPOSE_WINDOWS_FIXTURE_PASSWORD'));
    // Reading another window keeps the target's previous snapshot usable.
    await call('computer.observe', { app: 'pid:' + second.pid, window_id: second.window_id });
    result = await call('computer.type', { snapshot_id: result.snapshot.id, text: ' plus first' });
    assert.equal(result.action.delivery, 'background');
    assert.equal(result.action.verified, true);
    assert.ok(result.snapshot.elements.some(element => element.value === 'initial-fixture-value plus first'));
    result = await call('computer.paste', { snapshot_id: result.snapshot.id, text: ' plus second' });
    const field = result.snapshot.elements.find(element => element.value === 'initial-fixture-value plus first plus second');
    assert.ok(field);
    const old = result.snapshot.id;
    result = await call('computer.set-value', { snapshot_id: old, element: field.index, value: 'set-by-portal' });
    assert.equal(result.action.verified, true);
    assert.ok(result.snapshot.elements.some(element => element.value === 'set-by-portal'));
    await assert.rejects(call('computer.set-value', { snapshot_id: old, element: field.index, value: 'stale' }), /target_changed/);
    const button = result.snapshot.elements.find(element => element.name === 'Apply fixture');
    assert.ok(button);
    result = await call('computer.click', { snapshot_id: result.snapshot.id, element: button.index });
    assert.ok(result.snapshot.elements.some(element => element.value === 'clicked-fixture-value'));
    assert.equal(result.action.delivery, 'background');
    const toggle = result.snapshot.elements.find(element => element.name === 'Toggle fixture');
    assert.ok(toggle);
    result = await call('computer.click', { snapshot_id: result.snapshot.id, element: toggle.index });
    assert.equal(result.action.verified, true);
    assert.equal(result.action.delivery, 'background');
    const combo = result.snapshot.elements.find(element => element.name === 'Fixture options');
    assert.ok(combo);
    result = await call('computer.set-value', { snapshot_id: result.snapshot.id, element: combo.index, value: 'Beta' });
    assert.equal(result.action.verified, true);
    const list = result.snapshot.elements.find(element => element.name === 'Fixture list');
    assert.ok(list);
    result = await call('computer.scroll', { snapshot_id: result.snapshot.id, element: list.index, direction: 'down', pages: 0.5 });
    assert.equal(result.action.delivery, 'background');
    assert.ok(result.snapshot.elements.some(element => element.name.startsWith('Fixture row ') && element.name !== 'Fixture row 1'));
    await assert.rejects(call('computer.observe', { app: input.app, screenshot: true }), /explicit window_id/);
    result = await call('computer.observe', { ...input, screenshot: true });
    assert.equal(result.screenshot.mimeType, 'image/jpeg');
    assert.ok(result.imageSize.width > 0 && result.imageSize.height > 0);
    assert.equal(result.imageSize.pixelsPerPoint, result.imageSize.width / result.snapshot.window.width);
    const image = Buffer.from(result.screenshot.data, 'base64');
    assert.ok(image.length > 1000 && image.length <= 135000);
    assert.equal(image.subarray(0, 2).toString('hex'), 'ffd8');
    const subtreeTarget = result.snapshot.elements.find(element => element.name === 'Fixture list');
    assert.ok(subtreeTarget?.parent);
    const subtree = await call('computer.observe', {
      snapshot_id: result.snapshot.id, element: subtreeTarget.index,
      screenshot: true, screenshot_format: 'png', screenshot_scale: 0.5, screenshot_max_edge: 200,
    });
    assert.equal(subtree.snapshot.rootElement, subtreeTarget.index);
    assert.equal(subtree.snapshot.elements[0].name, 'Fixture list');
    assert.ok(!subtree.snapshot.elements.some(element => element.name === 'Apply fixture'));
    assert.equal(subtree.screenshot.mimeType, 'image/png');
    assert.equal(Buffer.from(subtree.screenshot.data, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(subtree.imageSize.width <= 200 && subtree.imageSize.height <= 200 && subtree.imageSize.pixelsPerPoint <= 0.5);
    const file = path.join(directory, 'window.jpg');
    await writeFile(file, image);
    execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', `
Add-Type -AssemblyName System.Drawing
$image=[System.Drawing.Bitmap]::FromFile($env:PORTAL_COMPUTER_TEST_IMAGE)
try {
 $pixel=$image.GetPixel([int]($image.Width/2),[int]($image.Height*0.75))
 if ($pixel.B -lt 100 -or $pixel.G -lt 70 -or $pixel.R -gt 150) { throw 'The target content was not preserved behind the magenta occluder.' }
} finally { $image.Dispose() }
`], { env: { ...process.env, PORTAL_COMPUTER_TEST_IMAGE: file }, timeout: 10000 });
  } finally {
    lines.close();
    for (const child of [driver, fixture, occluder]) if (child && child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    await rm(directory, { recursive: true, force: true });
  }
});
