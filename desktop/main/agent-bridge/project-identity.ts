import { createHash } from 'node:crypto';
import path from 'node:path';
import { workDirectoryKey } from '../../shared/work/domain';
import type { WorkProject } from '../../shared/work/types';

export function codexDirectoryProjectId(directory: string) {
  return (
    'codex_project_cwd_' +
    createHash('sha256').update(workDirectoryKey(directory)).digest('hex').slice(0, 32)
  );
}

export function directoryProject<T extends Pick<WorkProject, 'directory'>>(
  projects: T[],
  directory: string,
) {
  return projects
    .filter((project) => {
      if (!project.directory) return false;
      // Rust canonical paths carry the Windows \\?\ prefix; Node realpath may not.
      const relative = path.relative(
        path.toNamespacedPath(project.directory),
        path.toNamespacedPath(directory),
      );
      return (
        relative === '' ||
        (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
      );
    })
    .sort((a, b) => b.directory.length - a.directory.length)[0];
}
