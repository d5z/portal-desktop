import { TOWN_ENABLED } from '../../shared/environment';
import { showConfirmation } from '../app/confirmation';
import type { RegisterHandler } from '../app/ipc';
import { listSeparator } from '../../shared/i18n';
import { t } from '../locales/plugins';
import { dialog, type BrowserWindow } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { downloadBundle, downloadKit, unpackKit } from '../kits/install';
import { TownClient } from '../../shared/town/client';
import {
  groveEntryKind,
  pluginReleaseUrl,
  pluginUpgradeAvailable,
  PLUGIN_CAPABILITIES,
  type InstalledPlugin,
} from '../../shared/plugins/manifest';
import { PluginInstallConflict, type PluginRegistry, readPlugin } from './registry';

async function reviewPlugin(
  window: BrowserWindow,
  bundle: Awaited<ReturnType<typeof readPlugin>>,
  source: string,
  previous?: InstalledPlugin,
) {
  const manifest = bundle.manifest;
  const action = previous ? t('update') : t('installEnable');
  const added =
    previous &&
    manifest.capabilities.filter(
      (capability) => !previous.manifest.capabilities.includes(capability),
    );
  const update = previous
    ? t('addedCapabilities', {
        capabilities:
          (added &&
            added.map((capability) => PLUGIN_CAPABILITIES[capability]).join(listSeparator)) ||
          t('none'),
      })
    : '';
  const { response } = await showConfirmation(window, {
    title: previous ? t('updateTitle') : t('installTitle'),
    message: previous
      ? t('confirmUpdate', {
          name: manifest.name,
          previousVersion: previous.manifest.version,
          version: manifest.version,
        })
      : t('confirmInstall', { name: manifest.name, version: manifest.version }),
    detail: t('reviewDetails', {
      description: manifest.description,
      author: manifest.author,
      source,
      views: manifest.contributes.views.map((v) => v.title).join(listSeparator),
      slots:
        manifest.contributes.slots
          ?.map(
            (s) =>
              `${s.location === 'right-sidebar' ? t('sidebar') : t('resourceActions')} · ${s.title}`,
          )
          .join(listSeparator) || t('none'),
      capabilities:
        manifest.capabilities
          .map((capability) => PLUGIN_CAPABILITIES[capability])
          .join(listSeparator) || t('uiOnly'),
      update,
      sha256: bundle.sha256,
    }),
    buttons: [t('cancel'), action],
  });
  return response === 1;
}

interface PluginInstallHost {
  window: () => BrowserWindow | null;
  registry: PluginRegistry;
  closeWindows?: (id: string) => void;
}

export async function installOfficialPlugin(
  id: string,
  { window: getWindow, registry, closeWindows }: PluginInstallHost,
) {
  try {
    const bundle = await registry.officialPlugin(id);
    if (!bundle) return Response.json({ error: t('officialUnavailable') }, { status: 404 });
    const previous = (await registry.list()).plugins.find((plugin) => plugin.manifest.id === id);
    if (previous && !pluginUpgradeAvailable(bundle.manifest.version, previous.manifest.version))
      return Response.json({ error: t('alreadyCurrent') }, { status: 409 });
    const window = getWindow();
    if (!window) return Response.json({ error: t('mainWindowRequired') }, { status: 503 });
    if (!(await reviewPlugin(window, bundle, t('bundledPlugin'), previous)))
      return Response.json({ installed: false });
    await registry.install(bundle, { kind: 'bundled' }, previous?.sha256 ?? null);
    if (previous) closeWindows?.(id);
    return Response.json(
      { installed: true, version: bundle.manifest.version },
      { status: previous ? 200 : 201 },
    );
  } catch (error) {
    return Response.json(
      { error: (error as Error).message },
      { status: error instanceof PluginInstallConflict ? 409 : 500 },
    );
  }
}

export function registerPluginsIpc(
  options: PluginInstallHost & {
    handle: RegisterHandler;
    exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
    fetcher: typeof fetch;
  },
) {
  const { handle, exclusive, registry, fetcher } = options;
  handle('beings:plugins-list', () => registry.list());
  handle('beings:plugins-import', () =>
    exclusive(async () => {
      const window = options.window();
      if (!window) return;
      const choice = await dialog.showOpenDialog(window, {
        title: t('chooseManifest'),
        properties: ['openDirectory'],
      });
      if (choice.canceled || !choice.filePaths[0]) return;
      const bundle = await readPlugin(choice.filePaths[0]);
      if (!(await reviewPlugin(window, bundle, t('localDirectory')))) return;
      await registry.install(bundle, { kind: 'local' });
      return bundle.manifest.id;
    }),
  );
  if (TOWN_ENABLED)
    handle('beings:plugins-install', (id: string) =>
      exclusive(async () => {
        const detail = await new TownClient(() => '', fetcher).query({ kind: 'kit', id });
        if (!detail.ok) throw new Error(detail.message);
        if (detail.data.ambiguous || groveEntryKind(detail.data) !== 'plugin')
          throw new Error(t('selectGrovePlugin'));
        const release = pluginReleaseUrl(detail.data);
        const data = release
          ? await downloadBundle(release, fetcher)
          : detail.data.has_bundle === true || detail.data.source_url
            ? await downloadKit(id, fetcher)
            : (() => {
                throw new Error(t('missingRelease'));
              })();
        const temporary = await mkdtemp(path.join(os.tmpdir(), 'grove-plugin-'));
        try {
          const source = await unpackKit(
            data,
            path.join(temporary, 'unpacked'),
            'desktop.plugin.json',
          );
          const bundle = await readPlugin(source);
          if (
            bundle.manifest.name !== detail.data.name ||
            bundle.manifest.version !== detail.data.version
          )
            throw new Error(t('releaseMismatch'));
          const window = options.window();
          if (!window || !(await reviewPlugin(window, bundle, `Grove / ${id}`))) return false;
          await registry.install(bundle, { kind: 'grove', id });
          return true;
        } finally {
          await rm(temporary, { recursive: true, force: true });
        }
      }),
    );
  handle('beings:plugins-sidebar-slot-visible', (id, slot, visible) =>
    registry.setSidebarSlotVisible(id, slot, visible),
  );
  handle('beings:plugins-icon', (id, view, icon) => registry.setIcon(id, view, icon));
  handle('beings:plugins-placement', (id, view, placement) =>
    registry.setPlacement(id, view, placement),
  );
  handle('beings:plugins-enable', async (id: string, enabled: boolean) => {
    await registry.setEnabled(id, enabled);
    options.closeWindows?.(id);
  });
  handle('beings:plugins-remove', (id: string) =>
    exclusive(async () => {
      const window = options.window();
      if (!window) return false;
      const plugin = (await registry.list()).plugins.find((p) => p.manifest.id === id);
      if (!plugin) throw new Error(t('pluginMissing'));
      const choice = await showConfirmation(window, {
        title: t('uninstallTitle'),
        message: t('uninstallName', { name: plugin.manifest.name }),
        detail: t('retainPrivateData'),
        buttons: [t('cancel'), t('uninstall')],
      });
      if (choice.response !== 1) return false;
      await registry.remove(id);
      options.closeWindows?.(id);
      return true;
    }),
  );
  handle('beings:plugins-open', (id: string, view: string, command?: string, slot?: string) =>
    registry.open(id, view, command, slot),
  );
  handle('beings:plugins-close', (token: string) => registry.close(token));
  handle('beings:plugins-call', (token: string, method: string, value?: unknown) =>
    registry.call(token, method, value),
  );
}
