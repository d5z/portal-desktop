import { t } from '../../locales/plugins';
import { t as commonText } from '../../shared/locales/common';
import { SettingsField, SettingsItem } from '../../shared/components/settings-surface';
import { cloneElement, useId, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings';
import { dshRuntime, type Configuration } from './runtime';
/** Schema-driven fallback for plugins that do not register their own configuration page. */
export function DshConfigForm({
  view,
  onState,
}: {
  view: Configuration;
  onState: (state: { dirty: boolean; busy: boolean }) => void;
}) {
  const formId = useId();
  const { locale } = dshRuntime;
  useSyncExternalStore(locale.subscribe, locale.getSnapshot);
  const form = dshRuntime.configForm(view.ns);
  const store = useMemo(
    () => ({
      subscribe: form.subscribe.bind(form),
      getSnapshot: form.getSnapshot.bind(form),
    }),
    [form],
  );
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [edits, setEdits] = useState<Record<string, SettingsPathOp>>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [jsonDrafts, setJsonDrafts] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const dirty = !!(Object.keys(edits).length || Object.keys(jsonDrafts).length);
  useEffect(() => {
    onState({ dirty, busy });
  }, [dirty, busy, onState]);
  useEffect(() => () => onState({ dirty: false, busy: false }), [onState]);
  const edit = (path: string[], value: unknown, op: SettingsPathOp['op'] = 'set') => {
    const key = JSON.stringify(path);
    setError('');
    setInvalid((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setEdits((current) => ({ ...current, [key]: { op, path, value } }));
    if (op === 'unset')
      setJsonDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
  };
  const read = (value: unknown, name: string): unknown =>
    value && typeof value === 'object' ? Reflect.get(value, name) : undefined;
  const fields = (
    schema: Configuration['schema'],
    value: unknown,
    basePath: string[] = [],
  ): React.ReactNode =>
    Object.entries(schema?.dict || {}).map(([name, field]) => {
      if (field.meta?.hidden) return null;
      const path = [...basePath, name],
        key = JSON.stringify(path),
        pending = edits[key];
      const inherited = path.reduce<unknown>(read, snapshot.base);
      const current = pending
        ? pending.op === 'set'
          ? pending.value
          : (inherited ?? field.meta?.default)
        : read(value, name);
      const description = field.meta?.description;
      const label = description === undefined ? name : (locale.resolveText(description) ?? name);
      if (field.type === 'object')
        return (
          <fieldset key={key}>
            <legend>{label}</legend>
            {fields(field, read(value, name), path)}
          </fieldset>
        );
      const choices: unknown[] | undefined =
        field.type === 'union' && field.list?.every((item) => item.type === 'const')
          ? field.list.map((item) => item.value)
          : undefined;
      const control = choices ? (
        <select
          value={String(current ?? '')}
          onChange={(e) =>
            edit(
              path,
              choices.find((item) => String(item) === e.target.value),
            )
          }
        >
          {choices.map((item) => (
            <option key={String(item)}>{String(item)}</option>
          ))}
        </select>
      ) : field.type === 'boolean' ? (
        <input type="checkbox" checked={!!current} onChange={(e) => edit(path, e.target.checked)} />
      ) : ['number', 'natural', 'integer'].includes(field.type) ? (
        <input
          type="number"
          value={String(current ?? '')}
          min={field.meta?.min}
          max={field.meta?.max}
          onChange={(e) => edit(path, e.target.value === '' ? undefined : Number(e.target.value))}
        />
      ) : field.type === 'string' ? (
        <input
          type={field.meta?.role === 'secret' ? 'password' : 'text'}
          value={String(current ?? '')}
          autoComplete="off"
          placeholder={field.meta?.role === 'secret' ? t('secretPlaceholder') : ''}
          onChange={(e) => edit(path, e.target.value)}
        />
      ) : (
        <textarea
          value={jsonDrafts[key] ?? JSON.stringify(current ?? null, null, 2)}
          aria-invalid={!!invalid[key]}
          onChange={(e) => {
            setJsonDrafts((current) => ({ ...current, [key]: e.target.value }));
            try {
              edit(path, JSON.parse(e.target.value));
            } catch {
              setInvalid((current) => ({ ...current, [key]: t('requiresJson', { name }) }));
            }
          }}
        />
      );
      const id = `${formId}-${key}`;
      const input = cloneElement(control, { id, 'aria-label': label });
      const reset = (
        <button type="button" className="secondary" onClick={() => edit(path, undefined, 'unset')}>
          {t('restoreDefaults')}
        </button>
      );
      return field.type === 'boolean' ? (
        <SettingsItem key={key} label={label}>
          {input}
          {reset}
        </SettingsItem>
      ) : (
        <SettingsField key={key} label={label} htmlFor={id}>
          <div className="dsh-config-control">
            {input}
            {reset}
          </div>
        </SettingsField>
      );
    });
  return (
    <form
      className="dsh-config-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (
          busy ||
          Object.keys(invalid).length ||
          snapshot.status !== 'ready' ||
          !snapshot.writable
        )
          return;
        setBusy(true);
        setError('');
        try {
          if (await form.mutate(Object.values(edits), snapshot.revision)) {
            setEdits({});
            setJsonDrafts({});
          } else setError(t('settingsConflict'));
        } catch (error) {
          setError(String(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy || snapshot.status !== 'ready' || !snapshot.writable}>
        {fields(view.schema, snapshot.value)}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {Object.entries(invalid).map(([key, message]) => (
        <p key={key} role="alert">
          {message}
        </p>
      ))}
      <div className="settings-actions">
        <button
          className="primary"
          disabled={
            busy ||
            !!Object.keys(invalid).length ||
            snapshot.status !== 'ready' ||
            !snapshot.writable ||
            !Object.keys(edits).length
          }
        >
          {busy ? commonText('saving') : t('saveSettings')}
        </button>
      </div>
    </form>
  );
}
