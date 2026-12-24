import { t } from '../locales/work';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { workStorageKey, writeWorkJson } from './persist';
import type { WorkImportSelection } from '../../shared/work/types';

/** Import choices belong to a Being; selecting a project never grants execution access. */
export class WorkImports {
  private saving: Promise<unknown> = Promise.resolve();
  private accessing: Promise<unknown> = Promise.resolve();
  constructor(
    private directory: string,
    private projectAliases: () => Promise<Map<string, string>>,
    private checkNewTasks: (ids: string[]) => Promise<void>,
    private readonly subject?: string,
  ) {}
  private file(endpoint: string) {
    return path.join(this.directory, `${workStorageKey(endpoint, this.subject)}.json`);
  }
  private accessFile<T>(operation: () => Promise<T>) {
    // Windows cannot replace a selection file while another request is reading it.
    const access = this.accessing.then(operation);
    this.accessing = access.catch(() => {});
    return access;
  }
  read(endpoint: string) {
    return this.accessFile(() => this.load(endpoint));
  }
  importHistory(endpoint: string, history: WorkImportSelection, current: () => void) {
    return this.accessFile(async () => {
      const selected = await this.load(endpoint);
      await writeWorkJson(
        this.file(endpoint),
        {
          projectIds: [...new Set([...selected.projectIds, ...history.projectIds])],
          taskIds: [...new Set([...selected.taskIds, ...history.taskIds])],
        },
        current,
      );
    });
  }
  private async load(endpoint: string): Promise<WorkImportSelection> {
    const text = await readFile(this.file(endpoint), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return text === null ? { projectIds: [], taskIds: [] } : JSON.parse(text);
  }
  reconcileProjects(
    endpoint: string,
    selection: WorkImportSelection,
    aliases: Map<string, string>,
  ) {
    if (!selection.projectIds.some((id) => aliases.has(id))) return selection.projectIds;
    // Re-read inside the write queue so discovery cannot restore a concurrent deselection.
    return this.accessFile(async () => {
      const current = await this.load(endpoint);
      current.projectIds = [...new Set(current.projectIds.map((id) => aliases.get(id) || id))];
      await writeWorkJson(this.file(endpoint), current);
      return current.projectIds;
    });
  }
  async save(endpoint: string, input: unknown, patch = false): Promise<WorkImportSelection> {
    const selection = (value: unknown) => {
      const ids = value as WorkImportSelection | null;
      if (
        !ids ||
        !Array.isArray(ids.projectIds) ||
        !Array.isArray(ids.taskIds) ||
        !ids.projectIds.every((id) => typeof id === 'string') ||
        !ids.taskIds.every(
          (id) => typeof id === 'string' && /^agent_[a-z][a-z0-9-]*_[a-zA-Z0-9_-]+$/.test(id),
        )
      )
        throw new Error(t('invalidImportSelection'));
      return { projectIds: [...new Set(ids.projectIds)], taskIds: [...new Set(ids.taskIds)] };
    };
    const delta = input as { add?: unknown; remove?: unknown } | null;
    if (patch && !delta?.add && !delta?.remove) throw new Error(t('importSelectionRequired'));
    const added = patch ? delta?.add : input;
    const add = !patch || added !== undefined ? selection(added) : undefined;
    const remove = patch && delta?.remove !== undefined ? selection(delta.remove) : undefined;
    // Preserve edit order while allowing history reads during executor discovery.
    const write = this.saving.then(async () => {
      if (add?.taskIds.length) {
        const current = new Set((await this.read(endpoint)).taskIds);
        const added = add.taskIds.filter((id) => !current.has(id));
        if (added.length) await this.checkNewTasks(added);
      }
      const changedProjects = [...(add?.projectIds ?? []), ...(remove?.projectIds ?? [])];
      const aliases =
        patch && changedProjects.some((id) => id.startsWith('codex_project_'))
          ? await this.projectAliases()
          : undefined;
      return this.accessFile(async () => {
        const current = patch ? await this.load(endpoint) : { projectIds: [], taskIds: [] };
        for (const key of ['projectIds', 'taskIds'] as const) {
          const resolve = (id: string) => (key === 'projectIds' ? (aliases?.get(id) ?? id) : id);
          const selected = new Set(current[key].map(resolve));
          for (const id of add?.[key] || []) selected.add(resolve(id));
          for (const id of remove?.[key] || []) selected.delete(resolve(id));
          current[key] = [...selected];
        }
        await writeWorkJson(this.file(endpoint), current);
        return current;
      });
    });
    this.saving = write.catch(() => {});
    return write;
  }
}
