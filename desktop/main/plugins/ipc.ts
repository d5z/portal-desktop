import { dialog, type BrowserWindow } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { downloadBundle, downloadKit, unpackKit } from '../kits/install';
import { TownClient } from '../town/client';
import { OFFICIAL_WORK_PLUGIN, groveEntryKind, pluginReleaseUrl, pluginUpgradeAvailable, PLUGIN_CAPABILITIES, type InstalledPlugin } from '../../shared/plugins';
import { PluginInstallConflict, PluginRegistry, readPlugin } from './registry';

async function reviewPlugin(window: BrowserWindow, bundle: Awaited<ReturnType<typeof readPlugin>>, source: string, previous?: InstalledPlugin) {
  const manifest = bundle.manifest;
  const action = previous ? '更新' : '安装并启用';
  const added = previous && manifest.capabilities.filter(capability => !previous.manifest.capabilities.includes(capability));
  const update = previous ? `\n新增能力：${added && added.map(capability => PLUGIN_CAPABILITIES[capability]).join('、') || '无'}\n更新保留现有启停状态和插件配置。` : '';
  return (await dialog.showMessageBox(window, {
    type: 'question', title: previous ? '更新客户端插件' : '安装客户端插件',
    message: previous ? `将 ${manifest.name} 从 v${previous.manifest.version} 更新至 v${manifest.version}？` : `安装并启用 ${manifest.name} v${manifest.version}？`,
    detail: `${manifest.description}\n\n作者：${manifest.author}\n来源：${source}\n页面：${manifest.contributes.views.map(v => v.title).join('、')}\n插槽：${manifest.contributes.slots?.map(s => `${s.location === 'right-sidebar' ? '侧栏' : '资源操作'} · ${s.title}`).join('、') || '无'}\n能力：${manifest.capabilities.map(capability => PLUGIN_CAPABILITIES[capability]).join('、') || '仅界面'}${update}\n\n插件将在隔离页面中运行 JavaScript。\n内容 SHA-256：${bundle.sha256}\n摘要用于内容校验，不代表作者身份已验证。`,
    buttons: ['取消', action], defaultId: 0, cancelId: 0,
  })).response === 1;
}

interface PluginInstallHost {
  window: () => BrowserWindow | null;
  registry: PluginRegistry;
  closeWindows?: (id: string) => void;
}

export async function installOfficialWork({ window: getWindow, registry, closeWindows }: PluginInstallHost) {
  try {
    const bundle = await registry.officialWork();
    if (!bundle) return Response.json({ error: '当前客户端未提供官方事项示例。' }, { status: 404 });
    const previous = (await registry.list()).plugins.find(plugin => plugin.manifest.id === OFFICIAL_WORK_PLUGIN);
    if (previous && !pluginUpgradeAvailable(bundle.manifest.version, previous.manifest.version))
      return Response.json({ error: '所安装的插件已是当前版本或更新版本。' }, { status: 409 });
    const window = getWindow();
    if (!window) return Response.json({ error: '请从客户端主窗口安装插件。' }, { status: 503 });
    if (!await reviewPlugin(window, bundle, '客户端内置官方插件', previous)) return Response.json({ installed: false });
    await registry.install(bundle, { kind: 'bundled' }, previous?.sha256 ?? null);
    if (previous) closeWindows?.(OFFICIAL_WORK_PLUGIN);
    return Response.json({ installed: true, version: bundle.manifest.version }, { status: previous ? 200 : 201 });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: error instanceof PluginInstallConflict ? 409 : 500 });
  }
}

export function registerPluginsIpc(options: PluginInstallHost & {
  handle: (channel: string, callback: (...args: any[]) => unknown) => void;
  exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
  fetcher: typeof fetch;
}) {
  const { handle, exclusive, registry, fetcher } = options;
  handle('beings:plugins-list', () => registry.list());
  handle('beings:plugins-import', () => exclusive(async () => {
    const window = options.window(); if (!window) return false;
    const choice = await dialog.showOpenDialog(window, { title: '选择包含 desktop.plugin.json 的插件目录', properties: ['openDirectory'] });
    if (choice.canceled || !choice.filePaths[0]) return false;
    const bundle = await readPlugin(choice.filePaths[0]);
    if (!await reviewPlugin(window, bundle, '本地目录')) return false;
    await registry.install(bundle, { kind: 'local' }); return true;
  }));
  handle('beings:plugins-install', (id: string) => exclusive(async () => {
    const detail = await new TownClient(() => '', fetcher).query({ kind: 'kit', id });
    if (!detail.ok) throw new Error(detail.message);
    if (detail.data.ambiguous || groveEntryKind(detail.data) !== 'plugin') throw new Error('请选择具体的 Grove Plugin 条目（兼容带 plugin 标签的旧 App）。');
    const release = pluginReleaseUrl(detail.data);
    const data = release ? await downloadBundle(release, fetcher)
      : detail.data.has_bundle === true || detail.data.source_url ? await downloadKit(id, fetcher)
      : (() => { throw new Error('条目缺少插件下载包或固定的 GitHub Release。'); })();
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'grove-plugin-'));
    try {
      const source = await unpackKit(data, path.join(temporary, 'unpacked'), 'desktop.plugin.json');
      const bundle = await readPlugin(source);
      if (bundle.manifest.name !== detail.data.name || bundle.manifest.version !== detail.data.version) throw new Error('插件名称或版本与 Grove 条目不一致。');
      const window = options.window();
      if (!window || !await reviewPlugin(window, bundle, `Grove / ${id}`)) return false;
      await registry.install(bundle, { kind: 'grove', id }); return true;
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }));
  handle('beings:plugins-sidebar-slot-visible', (id, slot, visible) => registry.setSidebarSlotVisible(id, slot, visible));
  handle('beings:plugins-icon', (id, view, icon) => registry.setIcon(id, view, icon));
  handle('beings:plugins-placement', (id, view, placement) => registry.setPlacement(id, view, placement));
  handle('beings:plugins-enable', async (id: string, enabled: boolean) => { await registry.setEnabled(id, enabled); options.closeWindows?.(id); });
  handle('beings:plugins-remove', (id: string) => exclusive(async () => {
    const window = options.window(); if (!window) return false;
    const plugin = (await registry.list()).plugins.find(p => p.manifest.id === id);
    if (!plugin) throw new Error('插件不存在。');
    const choice = await dialog.showMessageBox(window, { type: 'question', title: '卸载插件', message: `卸载 ${plugin.manifest.name}？`, detail: '页面入口将移除。插件私有数据保留，重新安装同 ID 插件后可继续使用。', buttons: ['取消', '卸载'], defaultId: 0, cancelId: 0 });
    if (choice.response !== 1) return false;
    await registry.remove(id); options.closeWindows?.(id); return true;
  }));
  handle('beings:plugins-open', (id: string, view: string, command?: string, slot?: string) => registry.open(id, view, command, slot));
  handle('beings:plugins-close', (token: string) => registry.close(token));
  handle('beings:plugins-call', (token: string, method: string, value?: unknown) => registry.call(token, method, value));
}
