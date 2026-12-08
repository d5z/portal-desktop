import { groveEntryKind, type InstalledPlugin, type PluginManifest } from '../../../shared/plugins';
import type { LocalApp, LocalKit } from '../../../shared/types';
import type { Data } from './town';
const str = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';

export interface ToolEntry { key: string; kind: 'app' | 'kit' | 'plugin'; name: string; description: string; local: boolean; kit?: LocalKit; plugin?: InstalledPlugin; official?: PluginManifest; app?: LocalApp; remote?: Data }
export function toolEntries(remote: Data[], kits: LocalKit[], plugins: InstalledPlugin[], apps: LocalApp[], official: PluginManifest[] = []): ToolEntry[] {
  const entries: ToolEntry[] = [
    ...plugins.map(plugin => ({ key: `plugin:${plugin.manifest.id}`, kind: 'plugin' as const, name: plugin.manifest.name, description: plugin.manifest.description, local: true, plugin })),
    ...kits.map(kit => ({ key: `kit:${kit.name}`, kind: 'kit' as const, name: kit.name, description: kit.description, local: true, kit })),
    ...apps.map(app => ({ key: `app:${app.id}`, kind: 'app' as const, name: app.name, description: app.exists ? '已关联本机程序' : '关联的程序已不存在', local: app.exists, app })),
  ];
  for (const release of official) {
    const installed = entries.find(entry => entry.plugin?.manifest.id === release.id);
    if (installed) installed.official = release;
    else entries.push({ key: `plugin:${release.id}`, kind: 'plugin', name: release.name, description: release.description, local: false, official: release });
  }
  for (const item of remote) {
    const kind = groveEntryKind(item), id = str(item.id), name = str(item.name);
    // Only installed plugins can match a remote record. Two absent plugin IDs
    // must never merge unrelated Grove entries and overwrite their detail IDs.
    const found = entries.find(entry => entry.kind === kind && (kind === 'plugin'
      ? Boolean(typeof item.plugin_id === 'string' && item.plugin_id && entry.official?.id === item.plugin_id ||
        entry.plugin && ((id && entry.plugin.source.kind === 'grove' && entry.plugin.source.id === id) ||
        (typeof item.plugin_id === 'string' && item.plugin_id && entry.plugin.manifest.id === item.plugin_id)))
      : kind === 'kit' ? entry.name === name : entry.app?.id === id));
    if (found) { found.remote = item; continue; }
    entries.push({ key: `grove:${id}`, kind, name, description: str(item.description), local: false, remote: item });
  }
  return entries;
}
