import { listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { useRef, useState } from 'react';
import { Icon } from '../../shared/icons/icon';
import {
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

  const update = (save: () => void, message: string) => {
    try {
      save();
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
          disabled={!Object.keys(bindings).length}
          onClick={() =>
            update(() => {
              resetShortcuts();
              searchInput.current?.focus();
            }, t('restoredAllDefaultShortcuts'))
          }
        >
          {t('restoreAllDefaults')}
        </button>
        <div className="shortcut-settings-feedback">
          <span className="form-error" role="alert">
            {error}
          </span>
          <span className="shortcut-settings-notice" role="status">
            {notice}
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
                return (
                  <div className="shortcut-settings-row" key={id}>
                    <div>
                      <strong>{entry.label}</strong>
                      <div className="shortcut-settings-detail">{entry.detail}</div>
                    </div>
                    <div className="shortcut-settings-actions">
                      {isEditableShortcut(id) ? (
                        <>
                          <button
                            type="button"
                            className="shortcut-record"
                            aria-label={t('changeShortcutForLabel', { label: entry.label })}
                            aria-pressed={active}
                            data-shortcut-capture={active || undefined}
                            onClick={() => {
                              setRecording(active ? undefined : id);
                              setError('');
                              setNotice('');
                            }}
                            onBlur={() =>
                              setRecording((current) => (current === id ? undefined : current))
                            }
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
                            aria-label={t('clearShortcutForLabel', { label: entry.label })}
                            disabled={!keys.length}
                            onClick={(event) => {
                              const record =
                                event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
                                  '.shortcut-record',
                                );
                              update(
                                () => {
                                  setShortcut(id, null);
                                  record?.focus();
                                },
                                t('clearedLabel', { label: entry.label }),
                              );
                            }}
                          >
                            {t('clear')}
                          </button>
                          {Object.hasOwn(bindings, id) && (
                            <button
                              type="button"
                              aria-label={t('restoreDefaultShortcutForLabel', {
                                label: entry.label,
                              })}
                              onClick={(event) => {
                                const record =
                                  event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
                                    '.shortcut-record',
                                  );
                                update(
                                  () => {
                                    setShortcut(id, undefined);
                                    record?.focus();
                                  },
                                  t('restoredLabel', { label: entry.label }),
                                );
                              }}
                            >
                              {t('restoreDefaults')}
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          {keys.map((key) => (
                            <kbd key={key}>{shortcutLabel(key)}</kbd>
                          ))}
                          <span className="shortcut-settings-detail">{t('fixed')}</span>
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
                <div className="shortcut-settings-actions">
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
