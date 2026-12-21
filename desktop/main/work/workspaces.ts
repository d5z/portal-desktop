import { readFileSync } from 'node:fs';
import path from 'node:path';
import { workDirectoryKey } from '../../shared/work/domain';
import { AgentError } from '../agent-bridge/protocol';
import { t } from '../locales/work';
import { writeWorkJson } from './persist';

type WorkspaceHistory = Record<string, { roots: string[] }>;

// Keep the small directory index in memory. Session discovery checks ownership
// synchronously for each native session, including sessions from other Beings.
export class Workspaces {
  private records?: WorkspaceHistory;
  private writing: Promise<unknown> = Promise.resolve();
  constructor(
    private file: string,
    private portal: () => string,
  ) {}

  private get history() {
    if (!this.records) {
      let records: WorkspaceHistory;
      try {
        records = JSON.parse(readFileSync(this.file, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        records = {};
      }
      if (
        !records ||
        Array.isArray(records) ||
        typeof records !== 'object' ||
        !Object.entries(records).every(
          ([profile, entry]) =>
            /^[a-f0-9]{64}$/.test(profile) &&
            entry &&
            Array.isArray(entry.roots) &&
            entry.roots.every((root) => typeof root === 'string' && path.isAbsolute(root)),
        )
      )
        throw new AgentError(t('invalidProjectRecord'), 500);
      this.records = records;
    }
    return this.records;
  }

  roots(profile: string) {
    return new Set([this.portal(), ...(this.history[profile]?.roots || [])]);
  }

  contains(directory: string) {
    const parts = workDirectoryKey(directory).split(path.sep);
    for (let i = parts.length - 1; i > 0; i--) {
      if (!/^[a-f0-9]{64}$/.test(parts[i])) continue;
      for (const root of this.roots(parts[i])) {
        if (workDirectoryKey(path.join(root, 'Work')) === parts.slice(0, i).join(path.sep))
          return true;
      }
    }
    return false;
  }

  save(profile: string, directories: string[]) {
    const saved = this.writing.then(async () => {
      const all = this.history;
      const roots = new Set(all[profile]?.roots);
      const previousSize = roots.size;
      for (const directory of directories) roots.add(directory);
      if (roots.size === previousSize) return;
      const next = { ...all, [profile]: { roots: [...roots] } };
      await writeWorkJson(this.file, next);
      this.records = next;
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
}
