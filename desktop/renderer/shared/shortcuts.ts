import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';

export const shortcutGroups = ['全局快捷键', '聊天', '工作与 Town', '预览与阅读', '系统与控件'] as const;
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const windows = typeof navigator !== 'undefined' && /Win/.test(navigator.platform);
const primary = mac ? 'Meta' : 'Control';
const primaryKey = (code: string, shift = false) => [
  `${primary}+${shift ? 'Shift+' : ''}${code}`,
  ...(mac ? [`Control+${shift ? 'Shift+' : ''}${code}`] : []),
];

export const shortcuts = {
  chat: { group: '全局快捷键', scope: 'global', label: '返回主对话', detail: '在主窗口或聊天中返回 Being 对话', keys: primaryKey('Digit1') },
  search: { group: '全局快捷键', scope: 'global', label: '查找对话', detail: '打开对话搜索', keys: primaryKey('KeyF') },
  settings: { group: '全局快捷键', scope: 'global', label: '打开设置', detail: '打开客户端设置', keys: primaryKey('Comma') },
  commands: { group: '全局快捷键', scope: 'global', label: '打开插件命令', detail: '打开插件命令面板', keys: primaryKey('KeyP', true) },
  quote: { group: '聊天', scope: 'selection', label: '添加选中文本到聊天', detail: '选中对话中的正文后生效', keys: [`${primary}+KeyL`] },
  send: { group: '聊天', scope: 'chatInput', label: '发送聊天消息', detail: '聚焦聊天输入框；也可保存正在编辑的待发消息', keys: ['Enter'] },
  queue: { group: '聊天', scope: 'chatInput', label: '排队发送消息', detail: '聚焦聊天输入框；当前回复结束后发送', keys: primaryKey('Enter') },
  editQueued: { group: '聊天', scope: 'chatInput', label: '编辑最近的待发消息', detail: '聊天输入框为空时生效', keys: ['ArrowUp'] },
  sendWork: { group: '工作与 Town', scope: 'workInput', label: '发送工作消息', detail: '只在工作消息输入框内生效', keys: ['Enter', ...primaryKey('Enter')] },
  sendTown: { group: '工作与 Town', scope: 'townInput', label: '发送 Town 消息', detail: '只在 Town 消息正文输入框内生效', keys: primaryKey('Enter') },
  previewPage: { group: '预览与阅读', label: '切换图片或幻灯片', detail: '图片预览或幻灯片预览内翻页', keys: ['ArrowLeft', 'ArrowRight'] },
  imageZoom: { group: '预览与阅读', label: '缩放图片', detail: '图片预览内放大、缩小或恢复适合窗口大小', keys: ['Equal', 'Shift+Equal', 'Minus', 'Digit0'] },
  panelResize: { group: '预览与阅读', label: '调整面板宽度', detail: '聚焦分隔条时生效，按住 Shift 加大调整步长', keys: ['ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Home', 'End'] },
  remotePaste: { group: '预览与阅读', label: '粘贴到远程电脑', detail: '只在 Home 远程画面接收键盘输入时生效', keys: [...primaryKey('KeyV'), 'Shift+Insert'] },
  newline: { group: '系统与控件', label: '插入换行', detail: '输入框内换行', keys: ['Shift+Enter'] },
  dismiss: { group: '系统与控件', label: '关闭或取消', detail: '关闭当前菜单、弹窗或取消正在进行的编辑', keys: ['Escape'] },
  context: { group: '系统与控件', label: '打开上下文菜单', detail: '聚焦支持上下文菜单的项目时生效', keys: ['Shift+F10', 'ContextMenu'] },
  cursor: { group: '系统与控件', label: '导航与滚动', detail: '方向键用于移动光标或切换控件；翻页键用于滚动', keys: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'] },
  copy: { group: '系统与控件', label: '复制', detail: '系统文字编辑操作', keys: [`${primary}+KeyC`] },
  cut: { group: '系统与控件', label: '剪切', detail: '系统文字编辑操作', keys: [`${primary}+KeyX`] },
  paste: { group: '系统与控件', label: '粘贴', detail: '系统文字编辑操作', keys: [`${primary}+KeyV`] },
  pastePlain: { group: '系统与控件', label: '粘贴并匹配样式', detail: '由 macOS 编辑菜单处理', keys: mac ? ['Meta+Alt+Shift+KeyV'] : [] },
  selectAll: { group: '系统与控件', label: '全选', detail: '系统文字编辑操作', keys: [`${primary}+KeyA`] },
  undo: { group: '系统与控件', label: '撤销与重做', detail: '编辑器历史操作', keys: [`${primary}+KeyZ`, `${primary}+Shift+KeyZ`, ...(mac ? [] : ['Control+KeyY'])] },
  focus: { group: '系统与控件', label: '移动焦点', detail: '在控件之间前后移动', keys: ['Tab', 'Shift+Tab'] },
  devtools: { group: '系统与控件', label: '开发者工具', detail: '由桌面窗口处理', keys: mac ? ['F12', 'Meta+Alt+KeyI'] : ['F12'] },
  closeWindow: { group: '系统与控件', label: '关闭窗口', detail: '由 Windows 系统处理', keys: windows ? ['Alt+F4'] : [] },
  hideWindow: { group: '系统与控件', label: '最小化或隐藏窗口', detail: '由 macOS 应用和窗口菜单处理', keys: mac ? ['Meta+KeyM', 'Meta+KeyH', 'Meta+Alt+KeyH'] : [] },
  quit: { group: '系统与控件', label: '退出客户端', detail: '由 macOS 应用菜单处理', keys: mac ? ['Meta+KeyQ'] : [] },
  reload: { group: '系统与控件', label: '重新加载窗口', detail: '由 macOS 视图菜单处理', keys: mac ? ['Meta+KeyR'] : [] },
  windowZoom: { group: '系统与控件', label: '缩放客户端界面', detail: '由 macOS 视图菜单处理', keys: mac ? ['Meta+Shift+Equal', 'Meta+Minus', 'Meta+Digit0'] : [] },
  fullscreen: { group: '系统与控件', label: '切换全屏', detail: '由 macOS 视图菜单处理', keys: mac ? ['Meta+Control+KeyF'] : [] },
  pluginRecovery: { group: '系统与控件', label: '停用插件并重新加载', detail: '插件导致界面无法操作时使用', keys: [`${primary}+Alt+Shift+KeyP`] },
} satisfies Record<string, { group: typeof shortcutGroups[number]; label: string; detail: string; keys: string[]; scope?: string }>;

export type ShortcutId = keyof typeof shortcuts;
type EditableShortcut = { [Id in ShortcutId]: typeof shortcuts[Id] extends { scope: string } ? Id : never }[ShortcutId];
type Bindings = Partial<Record<EditableShortcut, string | null>>;
type Handlers = Partial<Record<EditableShortcut, (event: KeyboardEvent) => boolean | void>>;
const storageKey = 'beings:shortcut-bindings';
const ids = Object.keys(shortcuts) as ShortcutId[];
const modifiers = ['Meta', 'Control', 'Alt', 'Shift'] as const;
const codePattern = /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1\d|2[0-4])|Enter|Space|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|Comma|Period|Slash|Semicolon|Quote|Bracket(?:Left|Right)|Backslash|Backquote|Minus|Equal|ContextMenu)$/;
const keyCodes: Record<string, string> = { ',': 'Comma', '<': 'Comma', '.': 'Period', '>': 'Period', '/': 'Slash', '?': 'Slash', ' ': 'Space', ';': 'Semicolon', ':': 'Semicolon', "'": 'Quote', '"': 'Quote', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', '`': 'Backquote', '-': 'Minus', '=': 'Equal' };
const labels: Record<string, string> = { Meta: mac ? '⌘' : 'Win', Control: 'Ctrl', Alt: mac ? '⌥' : 'Alt', Shift: mac ? '⇧' : 'Shift', Enter: '↵', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc', Space: '空格', ContextMenu: '菜单键' };
for (const [key, code] of Object.entries(keyCodes)) labels[code] ??= key;
const system = /^(?:(?:Meta|Control)\+(?:Shift\+)?(?:Key[A-CIKQUVWXYZ]|KeyR|KeyT|Equal|Minus|Digit0)|(?:Meta|Alt)\+(?:Shift\+)?Tab|(?:Meta|Control)\+Space|Control\+Alt\+Delete|Alt\+F4|(?:Meta|Control)\+Alt\+Shift\+KeyP)$/;

export function shortcutKey(event: KeyboardEvent, physical = false) {
  const digit = /^\d$/.test(event.key);
  const fallback = keyCodes[event.key] || (digit ? `Digit${event.key}` : /^[a-z]$/i.test(event.key) ? `Key${event.key.toUpperCase()}` : event.key);
  let code = event.code || fallback;
  if (!physical) {
    if (event.code === 'NumpadEnter') code = 'Enter';
    else if (digit && event.code === `Numpad${event.key}`) code = fallback;
    if (!codePattern.test(code)) return undefined;
  }
  if (event.getModifierState?.('AltGraph')) return undefined;
  return [...modifiers.filter((_, index) => [event.metaKey, event.ctrlKey, event.altKey, event.shiftKey][index]), code].join('+');
}

export function shortcutLabel(key: string) {
  return key.split('+').map(part => labels[part] ?? part.replace(/^(Key|Digit)/, '')).join(mac ? ' ' : '+');
}
export function shortcutAria(keys: readonly string[]) {
  return keys.map(key => key.split('+').map(part => Object.hasOwn(keyCodes, labels[part]) ? labels[part] : part.replace(/^(Key|Digit)/, '')).join('+')).join(' ') || undefined;
}
export function isContextMenuShortcut(event: KeyboardEvent) {
  const key = shortcutKey(event);
  return !event.defaultPrevented && !event.isComposing && !event.repeat && !!key && shortcuts.context.keys.includes(key);
}
export function isEditableShortcut(id: ShortcutId): id is EditableShortcut { return 'scope' in shortcuts[id]; }
function keysFor(id: ShortcutId, bindings: Bindings) {
  const key = bindings[id as EditableShortcut];
  return key === undefined ? shortcuts[id].keys : key === null ? [] : [key];
}
function conflict(id: EditableShortcut, key: string, bindings: Bindings) {
  const entry = shortcuts[id];
  if (system.test(key) || /(?:^|\+)F12$/.test(key) || !mac && key.startsWith('Meta+'))
    return '此组合由系统或编辑器使用。';
  if (!codePattern.test(key.split('+').at(-1) || '') || !/^(?:Meta\+)?(?:Control\+)?(?:Alt\+)?(?:Shift\+)?[^+]+$/.test(key)) return '无法识别此组合。';
  if (/^(?:Alt\+)?(?:Shift\+)?(?:Key|Digit|Space|Comma|Period|Slash|Semicolon|Quote|Bracket|Backslash|Backquote|Minus|Equal)/.test(key))
    return '文字相关按键请加上 Ctrl 或 Command。';
  if (['global', 'selection'].includes(entry.scope) && !/^(?:Meta|Control|Alt)\+|^F\d+$/.test(key))
    return '此操作需要修饰键或功能键。';
  if (!key.includes('+') && !entry.keys.includes(key) && !/^F\d+$/.test(key))
    return '此按键用于焦点移动或编辑，请加上修饰键。';
  const other = ids.find(candidate => {
    if (candidate === id || !keysFor(candidate, bindings).includes(key)) return false;
    const rule = shortcuts[candidate];
    if (candidate === 'cursor' && entry.keys.includes(key)) return false;
    return !('scope' in rule) || rule.scope === entry.scope || ['global','selection'].includes(entry.scope) || ['global','selection'].includes(rule.scope);
  });
  return other ? `此组合已用于「${shortcuts[other].label}」。` : '';
}
function readBindings(raw: unknown) {
  const next: Bindings = {};
  if (raw && typeof raw === 'object') {
    for (const id of ids) {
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
try { bindings = readBindings(JSON.parse(localStorage.getItem(storageKey) || '{}')); } catch { /* Use defaults when storage is unavailable. */ }
const listeners = new Set<() => void>();
export const getShortcutBindings = () => bindings;
export function subscribeShortcutBindings(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function receiveShortcutBindings(raw: unknown) {
  bindings = readBindings(raw);
  listeners.forEach(listener => listener());
}
function persist(next: Bindings) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  bindings = next;
  listeners.forEach(listener => listener());
}
export function setShortcut(id: EditableShortcut, key: string | null | undefined) {
  const next = { ...bindings };
  if (key === undefined) delete next[id];
  else next[id] = key;
  for (const candidate of keysFor(id, next)) {
    const problem = conflict(id, candidate, next);
    if (problem) throw new Error(problem);
  }
  persist(next);
}
export function resetShortcuts() { persist({}); }
export function useShortcutBindings() {
  return useSyncExternalStore(subscribeShortcutBindings, getShortcutBindings);
}
export function shortcutKeys(id: ShortcutId, state = bindings) { return keysFor(id, state); }
export function builtinShortcutForKey(key: string) {
  const normalized = key.replace(/NumpadEnter$/, 'Enter').replace(/Numpad([0-9])$/, 'Digit$1');
  return ids.find(id => keysFor(id, bindings).includes(key) || keysFor(id, bindings).includes(normalized));
}
export function canonicalShortcut(code: string, mods: readonly string[]) {
  return [...modifiers.filter(mod => mods.includes(mod) || mod === primary && mods.includes('primary')), code].join('+');
}
type PluginShortcut = { id: string; label: string; keys: string[]; conflicts: string[] };
let pluginShortcuts: PluginShortcut[] = [];
const pluginListeners = new Set<() => void>();
export function publishPluginShortcuts(rows: PluginShortcut[]) {
  pluginShortcuts = rows;
  pluginListeners.forEach(listener => listener());
}
const subscribePlugins = (listener: () => void) => {
  pluginListeners.add(listener);
  return () => { pluginListeners.delete(listener); };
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
const documents = new WeakMap<Document, { handlers: Set<KeyboardHandler>; dispatch: KeyboardHandler }>();

/** One dispatcher per document, including the desktop floating composer. */
export function subscribeKeyboard(handler: KeyboardHandler, owner = document) {
  let entry = documents.get(owner);
  if (!entry) {
    const handlers = new Set<KeyboardHandler>();
    const dispatch: KeyboardHandler = event => {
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
  useEffect(() => owner === null ? undefined : subscribeKeyboard(handle, owner), [owner]);
}
