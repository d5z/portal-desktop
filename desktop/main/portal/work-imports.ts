import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { WorkImportSelection } from '../../shared/types';

/** Import choices belong to a Being; selecting a project never grants execution access. */
export class WorkImports {
  private accessing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  private file(endpoint: string) { return path.join(this.directory, `${createHash('sha256').update(endpoint).digest('hex')}.json`); }
  read(endpoint: string) {
    // Windows cannot replace the selection file while another request is reading it.
    const read = this.accessing.then(() => this.load(endpoint));
    this.accessing = read.catch(() => {});
    return read;
  }
  private async load(endpoint: string): Promise<WorkImportSelection> {
    const text = await readFile(this.file(endpoint), 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    return text === null ? { projectIds: [], taskIds: [] } : JSON.parse(text);
  }
  async save(endpoint: string, input: unknown, patch = false): Promise<WorkImportSelection> {
    const selection = (value: unknown) => {
      const ids = value as WorkImportSelection | null;
      if (!ids || !Array.isArray(ids.projectIds) || !Array.isArray(ids.taskIds) ||
        !ids.projectIds.every(id => typeof id === 'string') || !ids.taskIds.every(id => typeof id === 'string' && /^agent_[a-z][a-z0-9-]*_[a-zA-Z0-9_-]+$/.test(id)))
        throw new Error('导入选择格式无效。');
      return { projectIds: [...new Set(ids.projectIds)], taskIds: [...new Set(ids.taskIds)] };
    };
    const delta = input as { add?: unknown; remove?: unknown } | null;
    if (patch && !delta?.add && !delta?.remove) throw new Error('请选择要添加或移除的项目和会话。');
    const added = patch ? delta?.add : input;
    const add = !patch || added !== undefined ? selection(added) : undefined;
    const remove = patch && delta?.remove !== undefined ? selection(delta.remove) : undefined;
    const write = this.accessing.then(async () => {
      const current = patch ? await this.load(endpoint) : { projectIds: [], taskIds: [] };
      for (const key of ['projectIds', 'taskIds'] as const) {
        const selected = new Set(current[key]);
        for (const id of add?.[key] || []) selected.add(id);
        for (const id of remove?.[key] || []) selected.delete(id);
        current[key] = [...selected];
      }
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(`${file}.tmp`, JSON.stringify(current), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      return current;
    });
    this.accessing = write.catch(() => {});
    return write;
  }
}
