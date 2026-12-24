import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { workDirectoryKey } from '../../shared/work/domain';
import { workItemId } from '../../shared/work/location';
import { AgentError } from '../agent-bridge/protocol';
import { t } from '../locales/work';
import type { WorkData } from './items';

// Only relocate copied task directories of this Being. Executor sessions, projects,
// immutable snapshots and launch receipts keep their original identities.
export async function checkWorkDirectories(data: WorkData, previous: string, next: string) {
  const actual = await realpath(next).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!actual) {
    // A fresh Portal may have no Work tree. An offline destination is not an empty copy.
    await realpath(path.dirname(path.dirname(next)));
  } else if (workDirectoryKey(actual) !== workDirectoryKey(next)) {
    throw new AgentError(t('defaultDirectoryMoved'), 403);
  }
  const entries = actual ? await readdir(next, { withFileTypes: true }) : [];
  const copied = new Set(entries.filter((row) => row.isDirectory()).map((row) => row.name));
  // A partial restore must leave the whole ledger and its recovery journal intact.
  for (const item of data.items) {
    if (
      item.executionDirectory?.source === 'portal' &&
      item.executionDirectory.directory === path.join(previous, item.id) &&
      !copied.has(item.id)
    )
      throw new AgentError(t('defaultDirectoryMoved'), 409);
  }
  return copied;
}

export async function migrateWorkDirectories(data: WorkData, previous: string, next: string) {
  const copied = await checkWorkDirectories(data, previous, next);
  if (!copied.size) return;
  const results = new Map(data.results.map((result) => [result.id, result]));
  const owned = new Map<string, typeof data.results>();
  for (const result of data.results) {
    if (!result.workItemId) continue;
    const entries = owned.get(result.workItemId) ?? [];
    entries.push(result);
    owned.set(result.workItemId, entries);
  }
  for (const item of data.items) {
    if (
      !copied.has(item.id) ||
      !workItemId.test(item.id) ||
      item.workspace ||
      item.executionDirectory?.source === 'custom'
    )
      continue;
    const from = path.join(previous, item.id);
    const directory = path.join(next, item.id);
    const relocate = (source: string) => {
      const relative = path.relative(from, source);
      return !path.isAbsolute(relative) &&
        relative !== '..' &&
        !relative.startsWith('..' + path.sep)
        ? path.join(directory, relative)
        : source;
    };
    const runs = new Set(owned.get(item.id));
    for (const run of item.executions ?? []) {
      const result = results.get(run.resultId);
      if (result) runs.add(result);
      for (const file of run.files ?? []) if (file.source) file.source = relocate(file.source);
    }
    const last =
      item.executionDirectory?.directory ?? [...runs].findLast((result) => result.workdir)?.workdir;
    if (last === from) {
      item.executionDirectory = { directory, source: 'portal' };
      item.artifacts = item.artifacts.map((value) =>
        path.isAbsolute(value) ? relocate(value) : value,
      );
    }
    for (const result of runs) {
      if (result.workdir === from) {
        result.archivedWorkdir ??= from;
        result.workdir = directory;
      }
      for (const file of result.files ?? []) if (file.source) file.source = relocate(file.source);
    }
  }
}
