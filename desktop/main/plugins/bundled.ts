import path from 'node:path';
import work from '../../../plugins/work-example/desktop.plugin.json';
import { t } from '../locales/plugins';
import type { PluginManifest } from '../../shared/plugins/manifest';

// Forge copies these directories. The host checks the copied manifests against
// the IDs built into the application before offering or installing a release.
export function bundledPluginDirectories(root: string) {
  return new Map([[work.id, path.join(root, 'work-example')]]);
}

// Only project the first-party manifest for display. Verification and storage
// always use the exact metadata that shipped with the plugin.
export function bundledPluginDisplay(manifest: PluginManifest): PluginManifest {
  if (manifest.id !== work.id) return manifest;
  const name = t('workExample');
  const views = manifest.contributes.views.map((view) =>
    view.id === work.contributes.workView ? { ...view, title: name } : view,
  );
  return {
    ...manifest,
    name,
    description: t('workExampleDescription'),
    contributes: { ...manifest.contributes, views },
  };
}
