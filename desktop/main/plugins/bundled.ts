import path from 'node:path';
import work from '../../../plugins/work-example/desktop.plugin.json';

// Forge copies these directories. The host checks the copied manifests against
// the IDs built into the application before offering or installing a release.
export function bundledPluginDirectories(root: string) {
  return new Map([
    [work.id, path.join(root, 'work-example')],
  ]);
}
