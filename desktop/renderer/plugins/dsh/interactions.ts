import { listSeparator, localeRuntime, subscribeLocale } from '../../../shared/i18n';
import { t } from '../../locales/plugins';
import {
  builtinShortcutForKey,
  canonicalShortcut,
  publishPluginShortcuts,
  shortcutKey,
  shortcuts as builtinShortcuts,
  subscribeKeyboard,
  subscribeShortcutBindings,
} from '../../shared/shortcuts';
import { Service, type Context } from '@deepseek-ai/cordis';
import type { DshClientRuntime } from './runtime';
import type { DshCommand } from '../../../shared/plugins/dsh';

declare module '@deepseek-ai/cordis' {
  interface Context {
    layout: {
      selectPanel(key: string | null): void;
      openRightbar(track: boolean, fullscreen: boolean): void;
      closeRightbar(): void;
    };
    sidebarRight: { openTab(kind: string): void };
  }
}
export interface CommandDecoration {
  name: string;
  available?: () => boolean;
  ui: {
    kind: string;
    options(): Promise<{ id: string; label: string; detail?: string }[]>;
    onSelect(option: { id: string }, session: { sessionId: string }): Promise<void>;
  };
}
export interface SidebarTab {
  id: string;
  kind: string;
  title(): string;
  guide?: { title(): string }[];
}

export function installInteractions(ctx: Context, runtime: DshClientRuntime) {
  class CommandUi extends Service {
    decorations = new Map<string, CommandDecoration>();
    constructor() {
      super(ctx, 'commandUi');
    }
    decorate(def: CommandDecoration) {
      if (this.decorations.has(def.name))
        throw new Error(t('duplicateCommand', { name: def.name }));
      this.decorations.set(def.name, def);
      return this.ctx.effect(() => () => {
        this.decorations.delete(def.name);
      });
    }
    async candidates(): Promise<DshCommand[]> {
      const result = await ctx.get('remote.commands')!.list();
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    }
  }
  const commandUi = new CommandUi();
  class SidebarTabs extends Service {
    constructor() {
      super(ctx, 'sidebarRightTabs');
    }
    register(def: SidebarTab) {
      if (runtime.sidebarTabs.some((tab) => tab.id === def.id || tab.kind === def.kind))
        throw new Error(t('duplicateTab', { id: def.id }));
      runtime.sidebarTabs.push(def);
      runtime.changed();
      return this.ctx.effect(() => () => {
        runtime.sidebarTabs = runtime.sidebarTabs.filter((tab) => tab !== def);
        if (runtime.activeSidebarTab === def.id) {
          runtime.activeSidebarTab = undefined;
          runtime.closeRightbar();
        }
        runtime.changed();
      });
    }
  }
  new SidebarTabs();
  ctx.provide('sidebarRight', {
    openTab(kind: string) {
      const tab = runtime.sidebarTabs.find((tab) => tab.kind === kind);
      if (!tab) throw new Error(t('invalidSidebarType', { kind }));
      runtime.activeSidebarTab = tab.id;
      ctx.get('layout')!.openRightbar(true, false);
    },
  });
  type Shortcut = {
    id: string;
    label(): string;
    defaults: Record<string, { code: string; modifiers: string[] }>;
    regions?: string[];
    modals?: string[];
    resolve(context: unknown): { status: string; run?(): void };
  };
  const shortcuts = new Map<string, Shortcut>();
  const listeners = new Set<() => void>();
  const mac = /Mac/.test(navigator.platform);
  const profile =
    'desktop:' + (mac ? 'macos' : /Win/.test(navigator.platform) ? 'windows' : 'linux');
  let catalog: { id: string; label: string; keys: string[]; conflicts: string[] }[] = [];
  const signature = (binding: { code: string; modifiers: string[] }) =>
    canonicalShortcut(
      binding.code,
      binding.modifiers.map((mod) =>
        mod === 'primary' ? mod : mod.slice(0, 1).toUpperCase() + mod.slice(1),
      ),
    );
  let renderedHost = localeRuntime.getSnapshot();
  const publish = () => {
    renderedHost = localeRuntime.getSnapshot();
    const rows = [...shortcuts.values()].map((shortcut) => {
      const binding = shortcut.defaults[profile];
      const key = binding && signature(binding);
      const builtin = key && builtinShortcutForKey(key);
      const conflicts = key
        ? [
            ...(builtin ? [builtinShortcuts()[builtin].label] : []),
            ...[...shortcuts.values()]
              .filter(
                (other) =>
                  other !== shortcut &&
                  other.defaults[profile] &&
                  signature(other.defaults[profile]) === key,
              )
              .map((other) => other.id),
          ]
        : [];
      return { id: shortcut.id, label: shortcut.label(), conflicts, keys: key ? [key] : [] };
    });
    publishPluginShortcuts(rows);
    catalog = rows.map((row) => {
      const binding = shortcuts.get(row.id)?.defaults[profile];
      return {
        ...row,
        keys:
          binding && !row.conflicts.length
            ? [
                ...binding.modifiers.map((m) =>
                  m === 'primary' ? (mac ? 'Cmd+' : 'Ctrl+') : m + '+',
                ),
                binding.code.replace(/^Key/, ''),
              ]
            : [],
      };
    });
    runtime.shortcutConflicts = catalog
      .filter((row) => row.conflicts.length)
      .map((row) =>
        t('shortcutConflict', { label: row.label, keys: row.conflicts.join(listSeparator) }),
      );
    runtime.changed();
    listeners.forEach((fn) => fn());
  };
  class Shortcuts extends Service {
    catalog = {
      getSnapshot: () => catalog,
      subscribe(fn: () => void) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    constructor() {
      super(ctx, 'shortcuts');
    }
    register(def: Shortcut) {
      if (shortcuts.has(def.id)) throw new Error(t('duplicateShortcutId', { id: def.id }));
      shortcuts.set(def.id, def);
      publish();
      return this.ctx.effect(() => () => {
        shortcuts.delete(def.id);
        publish();
      });
    }
  }
  new Shortcuts();
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    const target = event.target instanceof Element ? event.target : null;
    const region = target?.closest('input, textarea, [contenteditable="true"]')
      ? 'editable'
      : 'page';
    const modal = document.querySelector('dialog[open]')?.id || null;
    for (const shortcut of shortcuts.values()) {
      const binding = shortcut.defaults[profile];
      if (
        !binding ||
        signature(binding) !== shortcutKey(event, true) ||
        catalog.find((row) => row.id === shortcut.id)?.conflicts.length
      )
        continue;
      if (shortcut.regions && !shortcut.regions.includes(region)) continue;
      if (modal && !shortcut.modals?.includes(modal)) continue;
      const result = shortcut.resolve({ source: 'keyboard', region, modal, target });
      if (result.status === 'handled') {
        event.preventDefault();
        result.run?.();
        break;
      }
    }
  };
  ctx.effect(() => {
    const stopKeyboard = subscribeKeyboard(keydown),
      stopBindings = subscribeShortcutBindings(publish),
      stopLocale = runtime.locale.subscribe(publish),
      // Explicit plugin preferences can leave the scope unchanged when Town's own
      // shortcut names and conflict messages change.
      stopHost = subscribeLocale(() => {
        if (renderedHost !== localeRuntime.getSnapshot()) publish();
      });
    return () => {
      stopKeyboard();
      stopBindings();
      stopLocale();
      stopHost();
      publishPluginShortcuts([]);
    };
  });
  return commandUi;
}
