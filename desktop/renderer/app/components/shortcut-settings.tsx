import { EmptyResults } from '../../shared/components/empty-results';
import { useRef, useState } from 'react';
import { Icon } from '../../shared/icons/icon';
import {
  isEditableShortcut, resetShortcuts, setShortcut, shortcutAria, shortcutGroups, shortcutKey, shortcutKeys, shortcutLabel, shortcuts, useShortcutBindings, usePluginShortcuts, type ShortcutId,
} from '../../shared/shortcuts';

export function ShortcutSettings() {
  const bindings = useShortcutBindings();
  const plugins = usePluginShortcuts();
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState<ShortcutId>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const normalize = (text: string) => text.toLowerCase().replace(/\s*\+\s*/g, '+').replace(/\b(?:cmd|command)\b/g, 'meta').replace(/\bctrl\b/g, 'control');
  const search = normalize(query.trim());
  const matches = (label: string, keys: readonly string[]) =>
    normalize(label).includes(search) || keys.some(key => [key, shortcutLabel(key), shortcutAria([key]) || ''].some(text => normalize(text).includes(search)));
  const rows = (Object.keys(shortcuts) as ShortcutId[]).filter(id => {
    const { group, label, detail } = shortcuts[id];
    const keys = shortcutKeys(id, bindings);
    return (isEditableShortcut(id) || keys.length > 0) && matches(`${group} ${label} ${detail}`, keys);
  });
  const pluginRows = plugins.filter(row => matches(`插件 ${row.label}`, row.keys));

  const update = (save: () => void, message: string) => {
    try {
      save();
      setNotice(message);
      setError('');
      setRecording(undefined);
    } catch (error) {
      setNotice('');
      setError(error instanceof Error ? error.message : '无法保存快捷键。');
    }
  };

  return <section className="shortcut-settings" aria-label="键盘快捷键设置">
    <div className="shortcut-settings-toolbar">
      <label><Icon name="search-20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true" />
        <input ref={searchInput} type="search" aria-label="搜索快捷键" placeholder="搜索快捷键" value={query}
        onChange={event => { setQuery(event.target.value); setRecording(undefined); }} /></label>
      <button type="button" disabled={!Object.keys(bindings).length}
        onClick={() => update(() => { resetShortcuts(); searchInput.current?.focus(); }, '已恢复全部默认快捷键。')}>恢复全部默认</button>
      <div className="shortcut-settings-feedback">
        <span className="form-error" role="alert">{error}</span>
        <span className="shortcut-settings-notice" role="status">{notice}</span>
      </div>
    </div>
    {shortcutGroups.map(group => {
      const items = rows.filter(id => shortcuts[id].group === group);
      if (!items.length) return null;
      return <section key={group} className="settings-group">
        <h3>{group}</h3>
        <div className="settings-section-card">
          {items.map(id => {
            const entry = shortcuts[id], keys = shortcutKeys(id, bindings);
            const active = recording === id;
            return <div className="shortcut-settings-row" key={id}>
              <div><strong>{entry.label}</strong><div className="shortcut-settings-detail">{entry.detail}</div></div>
              <div className="shortcut-settings-actions">
                {isEditableShortcut(id) ? <>
                  <button type="button" className="shortcut-record" aria-label={`修改${entry.label}的快捷键`} aria-pressed={active} data-shortcut-capture={active || undefined}
                    onClick={() => { setRecording(active ? undefined : id); setError(''); setNotice(''); }}
                    onBlur={() => setRecording(current => current === id ? undefined : current)}
                    onKeyDown={event => {
                      if (!active || event.key === 'Tab' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (event.repeat) return;
                      if (event.key === 'Escape') { setRecording(undefined); setError(''); return; }
                      const key = shortcutKey(event.nativeEvent);
                      if (key) update(() => setShortcut(id, key), `已保存「${entry.label}」。`);
                    }}>
                    {active ? '按下新组合，Esc 取消' : keys.length ? keys.map(key => <kbd key={key}>{shortcutLabel(key)}</kbd>) : '未分配'}
                  </button>
                  <button type="button" aria-label={`清除${entry.label}的快捷键`} disabled={!keys.length}
                    onClick={event => {
                      const record = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.shortcut-record');
                      update(() => { setShortcut(id, null); record?.focus(); }, `已清除「${entry.label}」。`);
                    }}>清除</button>
                  {Object.hasOwn(bindings, id) && <button type="button" aria-label={`恢复${entry.label}的默认快捷键`}
                    onClick={event => {
                      const record = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.shortcut-record');
                      update(() => { setShortcut(id, undefined); record?.focus(); }, `已恢复「${entry.label}」。`);
                    }}>恢复默认</button>}
                </> : <>{keys.map(key => <kbd key={key}>{shortcutLabel(key)}</kbd>)}<span className="shortcut-settings-detail">固定</span></>}
              </div>
            </div>;
          })}
        </div>
      </section>;
    })}
    {!!pluginRows.length && <section className="settings-group"><h3>插件</h3><div className="settings-section-card">
      {pluginRows.map(row => <div className="shortcut-settings-row" key={row.id}>
        <div><strong>{row.label}</strong><div className="shortcut-settings-detail">{row.conflicts.length ? `与「${row.conflicts.join('、')}」冲突，未启用` : '由插件管理'}</div></div>
        <div className="shortcut-settings-actions">{row.keys.map(key => <kbd key={key}>{shortcutLabel(key)}</kbd>)}</div>
      </div>)}
    </div></section>}
    {!rows.length && !pluginRows.length && <EmptyResults title="没有匹配的快捷键" description="试试按操作名称或键位搜索。"
      action={{ label: '清除搜索', onClick: () => setQuery('') }} />}
  </section>;
}
