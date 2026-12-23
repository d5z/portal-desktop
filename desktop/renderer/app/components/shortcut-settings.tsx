import { listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { useRef, useState } from 'react';
import { Icon } from '../../shared/icons/icon';
import {
  canonicalShortcut,
  shortcutModifiers,
  shortcutPickerCodes,
  isEditableShortcut,
  resetShortcuts,
  setShortcut,
  shortcutAria,
  shortcutGroups,
  shortcutKey,
  shortcutKeys,
  shortcutLabel,
  shortcuts,
  useShortcutBindings,
  usePluginShortcuts,
  type ShortcutId,
} from '../../shared/shortcuts';

function TouchKeys({ save }: { save: (key: string) => void }) {
  const [mods, setMods] = useState<string[]>([]);
  return (
    <div className="shortcut-touch-keys" data-shortcut-capture>
      {shortcutModifiers.map((mod) => (
        <button
          key={mod}
          type="button"
          aria-pressed={mods.includes(mod)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() =>
            setMods(mods.includes(mod) ? mods.filter((key) => key !== mod) : [...mods, mod])
          }
        >
          {shortcutLabel(mod)}
        </button>
      ))}
      <select
        aria-label={t('chooseShortcutKey')}
        value=""
        onChange={(event) => save(canonicalShortcut(event.target.value, mods))}
      >
        <option value="" disabled>
          {t('chooseShortcutKey')}
        </option>
        {shortcutPickerCodes.map((code) => (
          <option key={code} value={code}>
            {shortcutLabel(code)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function ShortcutSettings({ available }: { available?: readonly ShortcutId[] } = {}) {
  const bindings = useShortcutBindings();
  const plugins = usePluginShortcuts();
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState<ShortcutId>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/\s*\+\s*/g, '+')
      .replace(/\b(?:cmd|command)\b/g, 'meta')
      .replace(/\bctrl\b/g, 'control');
  const search = normalize(query.trim());
  const matches = (label: string, keys: readonly string[]) =>
    normalize(label).includes(search) ||
    keys.some((key) =>
      [key, shortcutLabel(key), shortcutAria([key]) || ''].some((text) =>
        normalize(text).includes(search),
      ),
    );
  const rows = (Object.keys(shortcuts()) as ShortcutId[]).filter((id) => {
    if (available && !available.includes(id)) return false;
    const { group, label, detail } = shortcuts()[id];
    const keys = shortcutKeys(id, bindings);
    return (
      (isEditableShortcut(id) || keys.length > 0) &&
      matches(`${shortcutGroups()[group]} ${label} ${detail}`, keys)
    );
  });
  const pluginRows = plugins.filter((row) =>
    matches(t('pluginLabel', { label: row.label }), row.keys),
  );

  const update = (save: () => void, message: string, trigger?: HTMLElement) => {
    try {
      save();
      trigger
        ?.closest('.shortcut-settings-actions')
        ?.querySelector<HTMLButtonElement>('.shortcut-record')
        ?.focus();
      setNotice(message);
      setError('');
      setRecording(undefined);
    } catch (error) {
      setNotice('');
      setError(error instanceof Error ? error.message : t('couldntSaveShortcut'));
    }
  };

  return (
    <section className="shortcut-settings" aria-label={t('keyboardShortcutSettings')}>
      <div className="shortcut-settings-toolbar">
        <label>
          <Icon
            name="search-20"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            aria-hidden="true"
          />
          <input
            ref={searchInput}
            type="search"
            aria-label={t('searchShortcuts')}
            placeholder={t('searchShortcuts')}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setRecording(undefined);
            }}
          />
        </label>
        <button
          type="button"
          className="shortcut-icon shortcut-reset-all"
          title={t('restoreAllDefaults')}
          aria-label={t('restoreAllDefaults')}
          disabled={!Object.keys(bindings).length}
          onClick={() =>
            update(() => {
              resetShortcuts();
              searchInput.current?.focus();
            }, t('restoredAllDefaultShortcuts'))
          }
        >
          <Icon name="lucide-list-restart" />
        </button>
        <div className="shortcut-settings-feedback">
          <span className="form-error" role="alert">
            {!recording && error}
          </span>
          <span className="shortcut-settings-notice" role="status">
            {notice || (!error && !recording && t('shortcutHint'))}
          </span>
        </div>
      </div>
      {Object.entries(shortcutGroups()).map(([group, title]) => {
        const items = rows.filter((id) => shortcuts()[id].group === group);
        if (!items.length) return null;
        return (
          <section key={group} className="settings-group">
            <h3>{title}</h3>
            <div className="settings-section-card">
              {items.map((id) => {
                const entry = shortcuts()[id],
                  keys = shortcutKeys(id, bindings);
                const active = recording === id;
                const editable = isEditableShortcut(id);
                const restore = t('restoreDefaultShortcutForLabel', { label: entry.label });
                const clear = t('clearShortcutForLabel', { label: entry.label });
                return (
                  <div className="shortcut-settings-row" key={id}>
                    <div>
                      <strong>{entry.label}</strong>
                      <div className="shortcut-settings-detail">{entry.detail}</div>
                    </div>
                    <div
                      className="shortcut-settings-actions"
                      data-fixed={!editable || undefined}
                      onBlur={(event) => {
                        if (active && !event.relatedTarget?.closest('.shortcut-touch-keys'))
                          setRecording(undefined);
                      }}
                    >
                      {editable ? (
                        <>
                          <button
                            type="button"
                            className="shortcut-record"
                            aria-label={t('changeShortcutForLabel', { label: entry.label })}
                            aria-pressed={active}
                            data-shortcut-capture={active || undefined}
                            onClick={(event) => {
                              event.currentTarget.focus();
                              setRecording(active ? undefined : id);
                              setError('');
                              setNotice('');
                            }}
                            onKeyDown={(event) => {
                              if (
                                !active ||
                                event.key === 'Tab' ||
                                event.nativeEvent.isComposing ||
                                event.keyCode === 229
                              )
                                return;
                              event.preventDefault();
                              event.stopPropagation();
                              if (event.repeat) return;
                              if (event.key === 'Escape') {
                                setRecording(undefined);
                                setError('');
                                return;
                              }
                              const key = shortcutKey(event.nativeEvent);
                              if (key)
                                update(
                                  () => setShortcut(id, key),
                                  t('savedLabel', { label: entry.label }),
                                );
                            }}
                          >
                            {active
                              ? t('pressANewShortcutOrEsc')
                              : keys.length
                                ? keys.map((key) => <kbd key={key}>{shortcutLabel(key)}</kbd>)
                                : t('unassigned')}
                          </button>
                          <button
                            type="button"
                            className="shortcut-icon shortcut-clear"
                            aria-label={clear}
                            title={clear}
                            disabled={!keys.length}
                            onClick={(event) =>
                              update(
                                () => setShortcut(id, null),
                                t('clearedLabel', { label: entry.label }),
                                event.currentTarget,
                              )
                            }
                          >
                            <Icon name="chat-close" />
                          </button>
                          <button
                            type="button"
                            className="shortcut-icon shortcut-reset"
                            aria-label={restore}
                            title={restore}
                            disabled={!Object.hasOwn(bindings, id)}
                            onClick={(event) =>
                              update(
                                () => setShortcut(id, undefined),
                                t('restoredLabel', { label: entry.label }),
                                event.currentTarget,
                              )
                            }
                          >
                            <Icon name="lucide-rotate-ccw" />
                          </button>
                          {active && (
                            <TouchKeys
                              save={(key) =>
                                update(
                                  () => setShortcut(id, key),
                                  t('savedLabel', { label: entry.label }),
                                )
                              }
                            />
                          )}
                          {active && error && (
                            <span className="form-error" role="alert">
                              {error}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          {keys.map((key) => (
                            <kbd key={key}>{shortcutLabel(key)}</kbd>
                          ))}
                          <span title={t('fixed')} role="img" aria-label={t('fixed')}>
                            <Icon name="lucide-lock-keyhole" />
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      {!!pluginRows.length && (
        <section className="settings-group">
          <h3>{t('plugins')}</h3>
          <div className="settings-section-card">
            {pluginRows.map((row) => (
              <div className="shortcut-settings-row" key={row.id}>
                <div>
                  <strong>{row.label}</strong>
                  <div className="shortcut-settings-detail">
                    {row.conflicts.length
                      ? t('disabledDueToConflictWithValue', {
                          value: row.conflicts.join(listSeparator),
                        })
                      : t('managedByPlugin')}
                  </div>
                </div>
                <div className="shortcut-settings-actions" data-fixed>
                  {row.keys.map((key) => (
                    <kbd key={key}>{shortcutLabel(key)}</kbd>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {!rows.length && !pluginRows.length && (
        <EmptyResults
          title={t('noMatchingShortcuts')}
          description={t('searchByActionOrKey')}
          action={{ label: commonText('clearSearch'), onClick: () => setQuery('') }}
        />
      )}
    </section>
  );
}
