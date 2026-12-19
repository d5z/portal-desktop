import { readFileSync } from 'node:fs';
import path from 'node:path';
import { workDirectoryKey } from '../../shared/work/domain';
import type { WorkWorkspace } from '../../shared/work/types';
import { AgentError } from '../agent-bridge/protocol';
import { t } from '../locales/work';
import { writeWorkJson } from './persist';

type Preference = { selected?: string; selectedByOwner?: Record<string, string>; roots: string[] };

// Keep the small directory index in memory. Session discovery checks ownership
// synchronously for each native session, including sessions from other Beings.
export class Workspaces {
  private records?: Record<string, Preference>;
  private writing: Promise<unknown> = Promise.resolve();
  constructor(
    private file: string,
    private portal: () => string,
    private owner: () => string | undefined = () => undefined,
  ) {}

  private get preferences() {
    if (!this.records) {
      let records: Record<string, Preference>;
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
            entry.roots.every((root) => typeof root === 'string' && path.isAbsolute(root)) &&
            (entry.selectedByOwner === undefined ||
              (entry.selectedByOwner &&
                typeof entry.selectedByOwner === 'object' &&
                !Array.isArray(entry.selectedByOwner) &&
                Object.entries(entry.selectedByOwner).every(
                  ([key, value]) => /^[a-f0-9]{64}$/.test(key) && entry.roots.includes(value),
                ))) &&
            (entry.selected === undefined || entry.roots.includes(entry.selected)),
        )
      )
        throw new AgentError(t('invalidProjectRecord'), 500);
      this.records = records;
    }
    return this.records;
  }

  current(profile: string): WorkWorkspace {
    const entry = this.preferences[profile];
    const owner = this.owner();
    const selected = owner ? entry?.selectedByOwner?.[owner] : entry?.selected;
    return { directory: selected || this.portal(), custom: !!selected };
  }

  roots(profile: string) {
    return new Set([this.current(profile).directory, ...(this.preferences[profile]?.roots || [])]);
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

  // Record a root once, including inherited Portal roots. Switching defaults
  // never moves existing work or grants access to the surrounding directory.
  save(profile: string, directories: string[], change?: { selected?: string; check: () => void }) {
    const owner = this.owner();
    const saved = this.writing.then(async () => {
      const all = this.preferences;
      if (!change && directories.every((directory) => all[profile]?.roots.includes(directory)))
        return;
      const roots = this.roots(profile);
      for (const directory of directories) roots.add(directory);
      const entry: Preference = { ...all[profile], roots: [...roots] };
      if (change && owner) {
        const selected = { ...entry.selectedByOwner };
        if (change.selected) selected[owner] = change.selected;
        else delete selected[owner];
        entry.selectedByOwner = selected;
      } else if (change) entry.selected = change.selected;
      const next = { ...all, [profile]: entry };
      change?.check();
      await writeWorkJson(this.file, next);
      this.records = next;
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
}
