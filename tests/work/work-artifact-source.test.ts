import { mkdir, readFile, readdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { createDeliveryFixture } from './delivery-fixture';

async function assignedDelivery() {
  const f = await createDeliveryFixture();
  const projectTask = await f.make('Project control');
  const item = await f.make('Already started', { projectId: '' });
  const base = 'work/items/' + item.id;
  await f.run(item);
  const directory = f.tasks.at(-1)!.workdir!;
  await f.finish('Ready for review');
  await f.api(base, { projectId: projectTask.projectId, expectedProjectId: '' }, 'PATCH');
  const value = 'same-name.txt';
  const source = path.join(directory, value);
  const other = path.join(f.project, value);
  await writeFile(source, 'OLD-SAME');
  await writeFile(other, 'PROJECT-SAME');
  const desktop = (action: string, body: object) =>
    f.network.handle(
      new Request('beings://desktop/api/' + base + '/' + action, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': 'fixture', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      'desktop',
    );
  return { f, item, base, directory, value, source, other, desktop };
}

test('only desktop can confirm an inspected source and stale selections never create a snapshot', async () => {
  const { f, item, base, directory, value, source, other, desktop } = await assignedDelivery();
  const before = await f.get(item);
  const response = await desktop('artifact-source', { value });
  expect(response.status).toBe(200);
  const confirmed = await response.json();
  expect(confirmed).toEqual({
    directory,
    projectDirectory: f.project,
    source,
    resultId: before.executions!.at(-1)!.resultId,
  });
  expect((await f.request(base + '/artifact-source', { value })).status).toBe(403);
  expect((await f.request(base + '/artifacts', { value, confirmed })).status).toBe(403);
  expect((await desktop('artifacts', { value })).status).toBe(409);
  const commit = (changes: object) =>
    desktop('artifacts', { value, confirmed: { ...confirmed, ...changes } });
  for (const change of [
    { source: other },
    { directory: f.project },
    { projectDirectory: '' },
    { resultId: null },
  ]) {
    expect((await commit(change)).status).toBe(409);
  }
  await writeFile(source + '#L3', 'literal name');
  expect((await desktop('artifact-source', { value: value + '#L3' })).status).toBe(400);
  expect(await f.get(item)).toEqual(before);
  const archive = path.join(f.root, 'work-projects', 'deliveries');
  await expect(stat(archive)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await commit({})).status).toBe(201);
  const after = await f.get(item);
  const delivery = after.executions!.at(-1)!;
  expect(delivery.resultId).not.toBe(confirmed.resultId);
  expect((await commit({})).status).toBe(409);
  expect(await f.get(item)).toEqual(after);
  const file = delivery.files![0];
  expect(file.source).toBe(source);
  await writeFile(source, 'edited after archive');
  expect(await readFile(file.path, 'utf8')).toBe('OLD-SAME');
  expect(await readFile(other, 'utf8')).toBe('PROJECT-SAME');
});

test('changing a symlink invalidates confirmation and cannot expand the working folder', async () => {
  const { f, item, directory, other, desktop } = await assignedDelivery();
  const value = 'alias/same-name.txt';
  const alias = path.join(directory, 'alias');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const source = path.join(directory, 'original');
  const alternate = path.join(directory, 'alternate');
  for (const folder of [source, alternate]) {
    await mkdir(folder);
    await writeFile(path.join(folder, 'same-name.txt'), path.basename(folder));
  }
  await symlink(source, alias, kind);
  const confirmed = await (await desktop('artifact-source', { value })).json();
  expect(confirmed.source).toBe(path.join(source, 'same-name.txt'));
  await unlink(alias);
  await symlink(alternate, alias, kind);
  expect((await desktop('artifacts', { value, confirmed })).status).toBe(409);
  await unlink(alias);
  await symlink(f.project, alias, kind);
  for (const input of [value, other, path.relative(directory, other), pathToFileURL(other).href]) {
    expect((await desktop('artifact-source', { value: input })).status).toBe(400);
    expect((await desktop('artifacts', { value: input, confirmed })).status).toBe(400);
  }
  expect((await f.get(item)).artifacts).toEqual([]);
});

test('an unstarted standalone task can add HTTPS links without resolving any folder', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Link only', { projectId: '' });
  const add = (value: string) => f.request('work/items/' + item.id + '/artifacts', { value });
  for (const input of ['same-name.txt', 'http://example.org/', 'https://user@example.org/']) {
    expect((await add(input)).status).toBe(400);
  }
  const link = 'https://example.org/fixtures?q=test#part';
  expect((await add(link)).status).toBe(201);
  expect((await f.get(item)).artifacts).toEqual([link]);
  await expect(stat(path.join(f.root, 'work-projects', 'deliveries'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

test('a legacy ledger with only the result workdir still resolves accepted task materials there', async () => {
  const { f, item, directory, value, source, desktop } = await assignedDelivery();
  await f.accept(item);
  const store = path.join(f.root, 'work-projects', 'items');
  const file = path.join(
    store,
    (await readdir(store)).find((name) => name.endsWith('.json'))!,
  );
  const saved = JSON.parse(await readFile(file, 'utf8'));
  delete saved.items.find((row: { id: string }) => row.id === item.id).executionDirectory;
  await writeFile(file, JSON.stringify(saved));
  f.tasks.length = 0;
  f.reopen();
  const before = await f.get(item);
  const confirmed = await (await desktop('artifact-source', { value })).json();
  expect(confirmed).toEqual({ directory, projectDirectory: f.project, source, resultId: null });
  expect((await desktop('artifacts', { value, confirmed })).status).toBe(201);
  const after = await f.get(item);
  expect(after.artifacts).toEqual([source]);
  expect(after.executions).toEqual(before.executions);
});
