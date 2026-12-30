import { DEVTOOLS_ENABLED, TOWN_ENABLED } from '../../shared/environment';
import { localized } from '../../shared/i18n';
import { t } from './locales/common';
import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';

export const shortcutGroups = localized(() => ({
  global: t('globalShortcuts'),
  chat: t('chat'),
  work: TOWN_ENABLED ? t('workAndTown') : t('work'),
  preview: t('previewAndReading'),
  system: t('systemAndControls'),
}));
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const windows = typeof navigator !== 'undefined' && /Win/.test(navigator.platform);
const primary = mac ? 'Meta' : 'Control';
const primaryKey = (code: string, shift = false) => [
  `${primary}+${shift ? 'Shift+' : ''}${code}`,
  ...(mac ? [`Control+${shift ? 'Shift+' : ''}${code}`] : []),
];

export const shortcuts = localized(
  () =>
    ({
      chat: {
        group: 'global',
        scope: 'global',
        label: t('returnToMainConversation'),
        detail: t('returnToBeingHint'),
        keys: primaryKey('Digit1'),
      },
      search: {
        group: 'global',
        scope: 'global',
        label: t('findConversation'),
        detail: t('openConversationSearch'),
        keys: primaryKey('KeyF'),
      },
      settings: {
        group: 'global',
        scope: 'global',
        label: t('openSettings'),
        detail: t('openClientSettings'),
        keys: primaryKey('Comma'),
      },
      commands: {
        group: 'global',
        scope: 'global',
        label: t('openPluginCommands'),
        detail: t('openPluginCommandPalette'),
        keys: primaryKey('KeyP', true),
      },
      quote: {
        group: 'chat',
        scope: 'selection',
        label: t('addSelectionToChat'),
        detail: t('selectTextInAConversationFirst'),
        keys: [`${primary}+KeyL`],
      },
      send: {
        group: 'chat',
        scope: 'chatInput',
        label: t('sendChatMessage'),
        detail: t('withChatInputFocusedAlsoSaves'),
        keys: ['Enter'],
      },
      queue: {
        group: 'chat',
        scope: 'chatInput',
        label: t('queueMessage'),
        detail: t('withChatInputFocusedSendAfter'),
        keys: primaryKey('Enter'),
      },
      editQueued: {
        group: 'chat',
        scope: 'chatInput',
        label: t('editLastQueuedMessage'),
        detail: t('whenTheChatInputIsEmpty'),
        keys: ['ArrowUp'],
      },
      sendWork: {
        group: 'work',
        scope: 'workInput',
        label: t('sendWorkMessage'),
        detail: t('onlyInTheWorkMessageField'),
        keys: ['Enter', ...primaryKey('Enter')],
      },
      sendTown: {
        group: 'work',
        scope: 'townInput',
        label: t('sendTownMessage'),
        detail: t('onlyInTheTownMessageBody'),
        keys: primaryKey('Enter'),
      },
      previewPage: {
        group: 'preview',
        label: t('switchImageOrSlide'),
        detail: t('navigateImagesOrSlidesInPreview'),
        keys: ['ArrowLeft', 'ArrowRight'],
      },
      imageZoom: {
        group: 'preview',
        label: t('zoomImage'),
        detail: t('zoomInZoomOutOrFit'),
        keys: ['Equal', 'Shift+Equal', 'Minus', 'Digit0'],
      },
      panelResize: {
        group: 'preview',
        label: t('resizePanel'),
        detail: t('resizeShortcutHelp'),
        keys: ['ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Home', 'End'],
      },
      remotePaste: {
        group: 'preview',
        label: t('pasteIntoRemoteComputer'),
        detail: t('whileTheHomeRemoteDesktopHas'),
        keys: [...primaryKey('KeyV'), 'Shift+Insert'],
      },
      newline: {
        group: 'system',
        label: t('insertLineBreak'),
        detail: t('newLineHint'),
        keys: ['Shift+Enter'],
      },
      dismiss: {
        group: 'system',
        label: t('closeOrCancel'),
        detail: t('closeTheCurrentMenuOrDialog'),
        keys: ['Escape'],
      },
      context: {
        group: 'system',
        label: t('openContextMenu'),
        detail: t('contextMenuHint'),
        keys: ['Shift+F10', 'ContextMenu'],
      },
      cursor: {
        group: 'system',
        label: t('navigateAndScroll'),
        detail: t('navigationKeysHint'),
        keys: [
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
          'PageUp',
          'PageDown',
          'Home',
          'End',
        ],
      },
      copy: {
        group: 'system',
        label: t('copy'),
        detail: t('systemTextEditing'),
        keys: [`${primary}+KeyC`],
      },
      cut: {
        group: 'system',
        label: t('cut'),
        detail: t('systemTextEditing'),
        keys: [`${primary}+KeyX`],
      },
      paste: {
        group: 'system',
        label: t('paste'),
        detail: t('systemTextEditing'),
        keys: [`${primary}+KeyV`],
      },
      pastePlain: {
        group: 'system',
        label: t('pasteAndMatchStyle'),
        detail: t('handledByTheMacosEditMenu'),
        keys: mac ? ['Meta+Alt+Shift+KeyV'] : [],
      },
      selectAll: {
        group: 'system',
        label: t('selectAll'),
        detail: t('systemTextEditing'),
        keys: [`${primary}+KeyA`],
      },
      undo: {
        group: 'system',
        label: t('undoAndRedo'),
        detail: t('editorHistory'),
        keys: [`${primary}+KeyZ`, `${primary}+Shift+KeyZ`, ...(mac ? [] : ['Control+KeyY'])],
      },
      focus: {
        group: 'system',
        label: t('moveFocus'),
        detail: t('moveBetweenControlsInEitherDirection'),
        keys: ['Tab', 'Shift+Tab'],
      },
      devtools: {
        group: 'system',
        label: t('developerTools'),
        detail: t('handledByTheDesktopWindow'),
        keys: mac ? ['F12', 'Meta+Alt+KeyI'] : ['F12'],
      },
      closeWindow: {
        group: 'system',
        label: t('closeWindow'),
        detail: t('handledByWindows'),
        keys: windows ? ['Alt+F4'] : [],
      },
      hideWindow: {
        group: 'system',
        label: t('minimizeOrHideWindow'),
        detail: t('macWindowMenuHint'),
        keys: mac ? ['Meta+KeyM', 'Meta+KeyH', 'Meta+Alt+KeyH'] : [],
      },
      quit: {
        group: 'system',
        label: t('quitClient'),
        detail: t('handledByTheMacosAppMenu'),
        keys: mac ? ['Meta+KeyQ'] : [],
      },
      reload: {
        group: 'system',
        label: t('reloadWindow'),
        detail: t('handledByTheMacosViewMenu'),
        keys: mac ? ['Meta+KeyR'] : [],
      },
      windowZoom: {
        group: 'system',
        label: t('zoomInterface'),
        detail: t('handledByTheMacosViewMenu'),
        keys: mac ? ['Meta+Shift+Equal', 'Meta+Minus', 'Meta+Digit0'] : [],
      },
      fullscreen: {
        group: 'system',
        label: t('toggleFullScreen'),
        detail: t('handledByTheMacosViewMenu'),
        keys: mac ? ['Meta+Control+KeyF'] : [],
      },
      pluginRecovery: {
        group: 'system',
        label: t('disablePluginsAndReload'),
        detail: t('pluginRecoveryHint'),
        keys: [`${primary}+Alt+Shift+KeyP`],
      },
    }) satisfies Record<
      string,
      {
        group: keyof ReturnType<typeof shortcutGroups>;
        label: string;
        detail: string;
        keys: string[];
        scope?: string;
      }
    >,
);

export type ShortcutId = keyof ReturnType<typeof shortcuts>;
type EditableShortcut = {
  [Id in ShortcutId]: ReturnType<typeof shortcuts>[Id] extends { scope: string } ? Id : never;
}[ShortcutId];
type Bindings = Partial<Record<EditableShortcut, string | null>>;
type Handlers = Partial<Record<EditableShortcut, (event: KeyboardEvent) => boolean | void>>;
const storageKey = 'beings:shortcut-bindings';
export const shortcutIds = (Object.keys(shortcuts()) as ShortcutId[]).filter(
  (id) => (TOWN_ENABLED || id !== 'sendTown') && (DEVTOOLS_ENABLED || id !== 'devtools'),
);
const modifiers = ['Meta', 'Control', 'Alt', 'Shift'] as const;
export const shortcutModifiers = mac ? modifiers : modifiers.slice(1);
const codePattern =
  /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1\d|2[0-4])|Enter|Space|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|Comma|Period|Slash|Semicolon|Quote|Bracket(?:Left|Right)|Backslash|Backquote|Minus|Equal|ContextMenu)$/;
const keyCodes: Record<string, string> = {
  ',': 'Comma',
  '<': 'Comma',
  '.': 'Period',
  '>': 'Period',
  '/': 'Slash',
  '?': 'Slash',
  ' ': 'Space',
  ';': 'Semicolon',
  ':': 'Semicolon',
  "'": 'Quote',
  '"': 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '`': 'Backquote',
  '-': 'Minus',
  '=': 'Equal',
};
const labels: Record<string, string> = {
  Meta: mac ? '⌘' : 'Win',
  Control: 'Ctrl',
  Alt: mac ? '⌥' : 'Alt',
  Shift: mac ? '⇧' : 'Shift',
  Enter: '↵',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  get Space() {
    return t('space');
  },
  get ContextMenu() {
    return t('menuKey');
  },
};
for (const [key, code] of Object.entries(keyCodes)) labels[code] ??= key;
export const shortcutPickerCodes = [
  ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => 'Key' + letter),
  ...Array.from('0123456789', (digit) => 'Digit' + digit),
  'Enter',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  ...new Set(Object.values(keyCodes)),
  ...Array.from({ length: 24 }, (_, i) => 'F' + (i + 1)).filter((code) => code !== 'F12'),
];
const system =
  /^(?:(?:Meta|Control)\+(?:Shift\+)?(?:Key[A-CIKQUVWXYZ]|KeyR|KeyT|Equal|Minus|Digit0)|(?:Meta|Alt)\+(?:Shift\+)?Tab|(?:Meta|Control)\+Space|Control\+Alt\+Delete|Alt\+F4|(?:Meta|Control)\+Alt\+Shift\+KeyP)$/;

export function shortcutKey(event: KeyboardEvent, physical = false) {
  const digit = /^\d$/.test(event.key);
  const fallback =
    keyCodes[event.key] ||
    (digit
      ? `Digit${event.key}`
      : /^[a-z]$/i.test(event.key)
        ? `Key${event.key.toUpperCase()}`
        : event.key);
  let code = event.code || fallback;
  if (!physical) {
    if (event.code === 'NumpadEnter') code = 'Enter';
    else if (digit && event.code === `Numpad${event.key}`) code = fallback;
    if (!codePattern.test(code)) return undefined;
  }
  if (event.getModifierState?.('AltGraph')) return undefined;
  return [
    ...modifiers.filter(
      (_, index) => [event.metaKey, event.ctrlKey, event.altKey, event.shiftKey][index],
    ),
    code,
  ].join('+');
}

export function shortcutLabel(key: string) {
  return key
    .split('+')
    .map((part) => labels[part] ?? part.replace(/^(Key|Digit)/, ''))
    .join(mac ? ' ' : '+');
}
export function shortcutAria(keys: readonly string[]) {
  return (
    keys
      .map((key) =>
        key
          .split('+')
          .map((part) =>
            Object.hasOwn(keyCodes, labels[part]) ? labels[part] : part.replace(/^(Key|Digit)/, ''),
          )
          .join('+'),
      )
      .join(' ') || undefined
  );
}
export function isContextMenuShortcut(event: KeyboardEvent) {
  const key = shortcutKey(event);
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.repeat &&
    !!key &&
    shortcuts().context.keys.includes(key)
  );
}
export function isEditableShortcut(id: ShortcutId): id is EditableShortcut {
  return 'scope' in shortcuts()[id];
}
function keysFor(id: ShortcutId, bindings: Bindings) {
  const key = bindings[id as EditableShortcut];
  return key === undefined ? shortcuts()[id].keys : key === null ? [] : [key];
}
function conflict(id: EditableShortcut, key: string, bindings: Bindings) {
  const entry = shortcuts()[id];
  if (system.test(key) || /(?:^|\+)F12$/.test(key) || (!mac && key.startsWith('Meta+')))
    return t('reservedShortcut');
  if (
    !codePattern.test(key.split('+').at(-1) || '') ||
    !/^(?:Meta\+)?(?:Control\+)?(?:Alt\+)?(?:Shift\+)?[^+]+$/.test(key)
  )
    return t('unrecognizedShortcut');
  if (
    /^(?:Alt\+)?(?:Shift\+)?(?:Key|Digit|Space|Comma|Period|Slash|Semicolon|Quote|Bracket|Backslash|Backquote|Minus|Equal)/.test(
      key,
    )
  )
    return t('addCtrlOrCommandToText');
  if (['global', 'selection'].includes(entry.scope) && !/^(?:Meta|Control|Alt)\+|^F\d+$/.test(key))
    return t('modifierKeyRequired');
  if (!key.includes('+') && !entry.keys.includes(key) && !/^F\d+$/.test(key))
    return t('addAModifierToKeysUsed');
  const other = shortcutIds.find((candidate) => {
    if (candidate === id || !keysFor(candidate, bindings).includes(key)) return false;
    const rule = shortcuts()[candidate];
    if (candidate === 'cursor' && entry.keys.includes(key)) return false;
    return (
      !('scope' in rule) ||
      rule.scope === entry.scope ||
      ['global', 'selection'].includes(entry.scope) ||
      ['global', 'selection'].includes(rule.scope)
    );
  });
  return other ? t('shortcutInUse', { label: shortcuts()[other].label }) : '';
}
function readBindings(raw: unknown) {
  const next: Bindings = {};
  if (raw && typeof raw === 'object') {
    for (const id of shortcutIds) {
      if (!isEditableShortcut(id)) continue;
      const value = (raw as Record<string, unknown>)[id];
      if (value === null || typeof value === 'string') next[id] = value;
    }
    for (const id of Object.keys(next) as EditableShortcut[]) {
      const value = next[id];
      if (typeof value === 'string' && conflict(id, value, next)) delete next[id];
    }
  }
  return next;
}
let bindings: Bindings = {};
try {
  bindings = readBindings(JSON.parse(localStorage.getItem(storageKey) || '{}'));
} catch {
  /* Use defaults when storage is unavailable. */
}
const listeners = new Set<() => void>();
export const getShortcutBindings = () => bindings;
export function subscribeShortcutBindings(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function receiveShortcutBindings(raw: unknown) {
  bindings = readBindings(raw);
  listeners.forEach((listener) => listener());
}
function persist(next: Bindings) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  bindings = next;
  listeners.forEach((listener) => listener());
}
export function setShortcut(id: EditableShortcut, key: string | null | undefined) {
  const next = { ...bindings };
  const defaults = shortcuts()[id].keys;
  if (key === undefined || (defaults.length === 1 && defaults[0] === key)) delete next[id];
  else next[id] = key;
  for (const candidate of keysFor(id, next)) {
    const problem = conflict(id, candidate, next);
    if (problem) throw new Error(problem);
  }
  persist(next);
}
export function resetShortcuts() {
  persist({});
}
export function useShortcutBindings() {
  return useSyncExternalStore(subscribeShortcutBindings, getShortcutBindings);
}
export function shortcutKeys(id: ShortcutId, state = bindings) {
  return keysFor(id, state);
}
export function builtinShortcutForKey(key: string) {
  const normalized = key.replace(/NumpadEnter$/, 'Enter').replace(/Numpad([0-9])$/, 'Digit$1');
  return shortcutIds.find(
    (id) => keysFor(id, bindings).includes(key) || keysFor(id, bindings).includes(normalized),
  );
}
export function canonicalShortcut(code: string, mods: readonly string[]) {
  return [
    ...modifiers.filter(
      (mod) => mods.includes(mod) || (mod === primary && mods.includes('primary')),
    ),
    code,
  ].join('+');
}
type PluginShortcut = { id: string; label: string; keys: string[]; conflicts: string[] };
let pluginShortcuts: PluginShortcut[] = [];
const pluginListeners = new Set<() => void>();
export function publishPluginShortcuts(rows: PluginShortcut[]) {
  pluginShortcuts = rows;
  pluginListeners.forEach((listener) => listener());
}
const subscribePlugins = (listener: () => void) => {
  pluginListeners.add(listener);
  return () => {
    pluginListeners.delete(listener);
  };
};
const getPluginShortcuts = () => pluginShortcuts;
export function usePluginShortcuts() {
  return useSyncExternalStore(subscribePlugins, getPluginShortcuts);
}

export function dispatchShortcuts(event: KeyboardEvent, handlers: Handlers) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  const key = shortcutKey(event);
  if (!key) return false;
  for (const id of Object.keys(handlers) as EditableShortcut[]) {
    if (!keysFor(id, bindings).includes(key)) continue;
    if (event.repeat ? id === 'editQueued' : handlers[id]?.(event) === false) continue;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return false;
}

type KeyboardHandler = (event: KeyboardEvent) => void;
const documents = new WeakMap<
  Document,
  { handlers: Set<KeyboardHandler>; dispatch: KeyboardHandler }
>();

/** One dispatcher per document, including the desktop floating composer. */
export function subscribeKeyboard(handler: KeyboardHandler, owner = document) {
  let entry = documents.get(owner);
  if (!entry) {
    const handlers = new Set<KeyboardHandler>();
    const dispatch: KeyboardHandler = (event) => {
      if ((event.target as Element | null)?.closest?.('[data-shortcut-capture]')) return;
      for (const listener of handlers) {
        if (event.defaultPrevented) break;
        listener(event);
      }
    };
    entry = { handlers, dispatch };
    documents.set(owner, entry);
    owner.addEventListener('keydown', dispatch, true);
  }
  const { handlers, dispatch } = entry;
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
    if (!handlers.size) {
      owner.removeEventListener('keydown', dispatch, true);
      documents.delete(owner);
    }
  };
}
export function useKeyboard(handler: KeyboardHandler, owner?: Document | null) {
  const handle = useEffectEvent(handler);
  useEffect(() => (owner === null ? undefined : subscribeKeyboard(handle, owner)), [owner]);
}
