import { useState, type FormEvent } from 'react';
import { activeDesktopTheme, defaultThemes, isThemeMode, isThemePreset, parseCodexTheme, selectedThemePreset, themePresets, type DesktopTheme } from '../../../shared/desktop-theme';
import { SettingsItem } from '../../shared/components/settings-surface';
import { Icon } from '../../shared/icons/icon';
import type { AppModel } from '../models/app';

const modes = [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']] as const;
const presets = ['ocean', 'forest', 'plum'] as const;
const colors = [
  ['surface', '背景色', '主界面和聊天的底色'],
  ['foreground', '前景色', '用于文字、选中图标、悬停和半透明覆盖层'],
  ['accent', '强调色', '用于开关、滑条和重点控件的实色'],
] as const;
const fontFields = [['ui', '界面字体'], ['content', '正文字体'], ['code', '代码字体']] as const;
const windowsFonts = ['Segoe UI', 'Microsoft YaHei UI', 'SimSun', 'SimHei', 'KaiTi', 'DengXian', 'Arial', 'Georgia'];
const macFonts = ['Helvetica Neue', 'PingFang SC', 'Songti SC', 'Kaiti SC', 'Heiti SC', 'Hiragino Sans GB', 'Arial', 'Georgia'];
const windowsCodeFonts = ['Cascadia Mono', 'Consolas', 'Courier New'];
const macCodeFonts = ['SF Mono', 'Menlo', 'Monaco', 'Courier New'];

export function AppearanceTheme({ app, onDefineTheme }: { app: AppModel; onDefineTheme: () => void }) {
  const variant = app.colorScheme;
  const preferences = app.themePreferences;
  const preset = selectedThemePreset(preferences, variant);
  const palette = activeDesktopTheme(preferences, variant);
  const draft = app.desktopPalette;
  const custom = preset === 'custom' || draft !== palette;
  const pluginTheme = document.body.hasAttribute('data-town-dsh-theme');
  const selection = custom ? 'custom' : preset === 'portal' ? (pluginTheme ? 'plugin' : preferences.mode) : preset;
  const [importOpen, setImportOpen] = useState(false);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const windows = app.api.platform === 'win32';

  async function applyImport(text: string) {
    try {
      const imported = parseCodexTheme(text);
      if (await app.changeDesktopTheme({ ...imported, activate: true })) {
        setImportOpen(false);
        setSource('');
        setError('');
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法导入主题。');
    }
  }

  function editTheme(next: DesktopTheme) {
    setError('');
    app.editDesktopTheme(variant, next);
  }

  async function exportTheme() {
    setExporting(true);
    try {
      if (await app.api.exportDesktopTheme?.(variant, draft)) app.toast('Codex 主题已导出。');
    } catch (error) {
      app.toastError(error);
    } finally {
      setExporting(false);
    }
  }

  return <div id="desktop-theme-panel" className="settings-section-card">
      <SettingsItem label="主题">
        <div className="desktop-theme-actions desktop-theme-toolbar">
          {app.api.desktopTheme && <button type="button" className="desktop-theme-icon" aria-label="导入 Codex 主题"
            title="导入 Codex 主题" aria-expanded={importOpen} disabled={app.themeSaving}
            onClick={() => { setError(''); setImportOpen(!importOpen); }}>
            <Icon name="chat-download" aria-hidden="true" />
          </button>}
          {app.api.exportDesktopTheme && <button type="button" className="desktop-theme-icon" aria-label="导出 Codex 主题"
            title="导出 Codex 主题" disabled={app.themeSaving || exporting} onClick={() => void exportTheme()}>
            <Icon name="chat-upload" aria-hidden="true" />
          </button>}
          {app.api.desktopTheme && <button type="button" className="button"
            disabled={app.themeSaving || !app.chatSource || app.chatLoading}
            style={{ whiteSpace: 'nowrap' }} onClick={onDefineTheme}>Being 定义</button>}
          <select id="theme-toggle" className="desktop-theme-select" aria-label="主题预设" value={selection} disabled={app.themeSaving}
            onChange={event => {
              const next = event.target.value;
              setError('');
              if (isThemeMode(next)) {
                if (app.api.desktopTheme) void app.changeDesktopTheme({ mode: next, preset: 'portal' });
                else if (next !== 'system') void app.setTheme(next);
              } else if (next === 'custom') {
                const savedVariant = preferences.customVariant ?? (preferences.themes.dark ? 'dark' : preferences.themes.light ? 'light' : 'dark');
                const savedTheme = preferences.themes[savedVariant] ?? defaultThemes.dark;
                void app.changeDesktopTheme({ variant: savedVariant, theme: savedTheme, activate: true });
              } else if (isThemePreset(next)) {
                void app.changeDesktopTheme({ variant, preset: next, activate: true });
              }
            }}>
            {pluginTheme && <option value="plugin" disabled>插件主题</option>}
            {modes.filter(([mode]) => mode !== 'system' || !!app.api.desktopTheme).map(([mode, label]) =>
              <option key={mode} value={mode}>{label}</option>)}
            {app.api.desktopTheme && presets.map(value => <option key={value} value={value}>{themePresets[value]}</option>)}
            {app.api.desktopTheme && <option value="custom">自定义</option>}
          </select>
        </div>
      </SettingsItem>
      {app.api.desktopTheme && <>
      {importOpen && <div className="desktop-theme-import">
        <label htmlFor="desktop-theme-source">粘贴 Codex 主题文本</label>
        <textarea id="desktop-theme-source" rows={3} value={source} maxLength={128_000}
          placeholder="codex-theme-v1:{…}" onChange={event => { setSource(event.target.value); setError(''); }} />
        <div className="desktop-theme-actions">
          <label className="desktop-theme-file">选择主题文件
            <input type="file" accept=".json,.txt,.codex-theme,.theme" disabled={app.themeSaving} onChange={async event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              if (file.size > 128_000) { setError('主题文件过大。'); return; }
              try { await applyImport(await file.text()); }
              catch { setError('无法读取主题文件。'); }
            }} />
          </label>
          <button type="button" disabled={!source.trim() || app.themeSaving} onClick={() => void applyImport(source)}>导入主题</button>
        </div>
      </div>}
      {colors.map(([key, label, description]) => {
        const value = draft[key] ?? draft.ink;
        const edit = (event: FormEvent<HTMLInputElement>) => {
          const color = event.currentTarget.value.toUpperCase();
          const current = app.desktopPalette;
          if (color !== (current[key] ?? current.ink)) editTheme({ ...current, [key]: color });
        };
        return <SettingsItem key={key} label={label} description={description} htmlFor={`desktop-theme-${key}`}>
          <span className="desktop-theme-color">
            <input type="color" id={`desktop-theme-${key}`} value={value.toLowerCase()} disabled={app.themeSaving} onInput={edit} onChange={edit} />
            <output>{value}</output>
          </span>
        </SettingsItem>;
      })}
      {fontFields.map(([key, label]) => {
        const suggested = key === 'code' ? (windows ? windowsCodeFonts : macCodeFonts) : (windows ? windowsFonts : macFonts);
        const selected = draft.fonts[key] ?? '';
        return <SettingsItem key={key} label={label} htmlFor={`desktop-theme-font-${key}`}>
          <select className="desktop-theme-select" id={`desktop-theme-font-${key}`} value={selected} disabled={app.themeSaving}
            onChange={event => {
              const fonts = { ...draft.fonts, [key]: event.target.value || null };
              delete fonts[`${key}Face`];
              editTheme({ ...draft, fonts });
            }}>
            <option value="">{key === 'content' ? '跟随界面字体' : '系统默认'}</option>
            {selected && !suggested.includes(selected) && <option value={selected}>{selected}</option>}
            {suggested.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </SettingsItem>;
      })}
      {error && <p className="form-error desktop-theme-error" role="alert">{error}</p>}
      </>}
    </div>;
}
