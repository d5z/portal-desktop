import path from 'node:path';

// Forge and the plugin host share this allowlist of manifest IDs and resource directories.
const releases: [id: string, directory: string][] = [];

export function bundledPluginDirectories(root: string) {
  return new Map(releases.map(([id, directory]) => [id, path.join(root, directory)]));
}
