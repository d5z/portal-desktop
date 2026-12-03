import { thingsCopy } from '../../shared/lib/things-copy';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WorkPhase, WorkTaskSettings } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { SettingsItem } from '../../shared/components/settings-surface';
import styles from './work-task-settings.module.scss';

export function WorkTaskSettingsPanel({ work }: { work: WorkModel }) {
  const [settings, setSettings] = useState<WorkTaskSettings>();
  const [phases, setPhases] = useState<WorkPhase[]>([]);
  const [defaultId, setDefaultId] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'phases' | 'labels'>('phases');

  const newPhase = useRef<HTMLInputElement>(null);
  const addedPhaseId = useRef('');
  useLayoutEffect(() => {
    if (addedPhaseId.current && newPhase.current) {
      newPhase.current.focus();
      addedPhaseId.current = '';
    }
  }, [phases]);
  const load = async () => {
    const [next, items] = await Promise.all([
      work.workRequest<WorkTaskSettings>('items/settings'),
      work.workRequest<Array<{ phaseId?: string }>>('items'),
    ]);
    setSettings(next);
    setPhases(next.phases);
    setDefaultId(next.defaultPhaseId);
    setCounts(items.reduce<Record<string, number>>((counts, item) => {
      if (item.phaseId) counts[item.phaseId] = (counts[item.phaseId] || 0) + 1;
      return counts;
    }, {}));
    setMapping({});
  };
  useEffect(() => { if (work.endpoint) void load().catch(error => setError(error.message)); }, [work.endpoint]);
  const removed = settings?.phases.filter(phase => counts[phase.id] && !phases.some(row => row.id === phase.id)) || [];
  const migrations = Object.fromEntries(removed.map(phase => [phase.id, { to: mapping[phase.id] || '', count: counts[phase.id] }]));
  const save = async (fields: object) => {
    if (!settings || busy) return;
    setBusy(true); setError('');
    try {
      await work.saveTaskSettings({ ...fields, revision: settings.revision });
      await load();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const arrange = (index: number, delta: number) => {
    const next = [...phases];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    setPhases(next);
  };
  const dirty = settings && (defaultId !== settings.defaultPhaseId || phases.length !== settings.phases.length ||
    phases.some((phase, index) => {
      const original = settings.phases[index];
      return phase.id !== original.id || phase.name !== original.name || phase.color !== original.color;
    }));
  return <section className={styles.settings}>
    <header className={styles.toolbar}>
      <div className="theme-options" role="group" aria-label={thingsCopy.settings}>
        <button type="button" aria-pressed={tab === 'phases'} onClick={() => setTab('phases')}>工作阶段</button>
        <button type="button" aria-pressed={tab === 'labels'} onClick={() => setTab('labels')}>标签</button>
      </div>
    </header>
    {!settings && !error && <p role="status">{work.endpoint ? thingsCopy.loadingSettings : '请先连接 Being。'}</p>}
    {error && <div role="alert" className={styles.feedback}><p>{error}</p><button type="button" disabled={busy} onClick={() => {
      setError(''); void load().catch(error => setError(error.message));
    }}>重新读取设置</button></div>}
    {settings && (tab === 'phases' ? <fieldset disabled={busy} aria-label="工作阶段">
      <ol>{phases.map((phase, index) => <li className={styles.phase} key={phase.id}>
        <input type="color" aria-label={phase.name + '颜色'} value={phase.color} onChange={event =>
          setPhases(phases.map(row => row.id === phase.id ? { ...row, color: event.target.value } : row))} />
        <input ref={addedPhaseId.current === phase.id ? newPhase : undefined} aria-label={`阶段名称 ${index + 1}`} value={phase.name} maxLength={40} onChange={event =>
          setPhases(phases.map(row => row.id === phase.id ? { ...row, name: event.target.value } : row))} />
        <IconButton label={`上移 ${phase.name}`} disabled={index === 0} onClick={() => arrange(index, -1)}>
          <Icon name="lucide-chevron-down" className={styles.up} />
        </IconButton>
        <IconButton label={`下移 ${phase.name}`} disabled={index === phases.length - 1} onClick={() => arrange(index, 1)}>
          <Icon name="lucide-chevron-down" />
        </IconButton>
        <IconButton label={`移除 ${phase.name}`} onClick={() => {
          setPhases(phases.filter(row => row.id !== phase.id));
          if (defaultId === phase.id) setDefaultId('');
        }}><Icon name="lucide-trash" /></IconButton>
      </li>)}</ol>
      <button type="button" className={styles.add} onClick={() => {
        const id = crypto.randomUUID();
        addedPhaseId.current = id;
        setPhases([...phases, { id, name: '', color: '#64748b' }]);
      }}><Icon name="lucide-plus" />添加阶段</button>
      <SettingsItem label="新任务默认阶段" htmlFor="things-default-phase">
        <select id="things-default-phase" value={defaultId} onChange={event => setDefaultId(event.target.value)}>
          <option value="">无阶段</option>{phases.map(row => <option key={row.id} value={row.id}>{row.name || '未命名'}</option>)}
        </select>
      </SettingsItem>
      {removed.map(phase => <label key={phase.id}>「{phase.name}」有 {counts[phase.id]} 条任务，迁移到
        <select aria-label={`迁移 ${phase.name}`} value={mapping[phase.id] ?? '__choose'} onChange={event => setMapping({ ...mapping, [phase.id]: event.target.value })}>
          <option value="__choose" disabled>选择目标</option><option value="">无阶段</option>
          {phases.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </label>)}
      <button type="button" className={styles.save} disabled={!dirty || busy || phases.some(row => !row.name.trim()) || removed.some(row => mapping[row.id] === undefined)}
        onClick={() => void save({ phases, defaultPhaseId: defaultId, migrations })}>{busy ? '正在保存…' : removed.length ? '确认迁移并保存' : '保存阶段'}</button>
    </fieldset> : <fieldset disabled={busy} aria-label="标签设置">
      {!settings.labels.length && <p>还没有标签。在任务中添加第一个标签。</p>}
      <ol>{settings.labels.map(label => <li key={label.id}>
        <form key={label.name} onSubmit={event => {
          event.preventDefault();
          void save({ labelId: label.id, name: new FormData(event.currentTarget).get('name') });
        }}>
          <input name="name" aria-label={`标签名称 · ${label.name}`} required maxLength={40} defaultValue={label.name} />
          <button type="submit" disabled={busy}>改名</button>
          <button type="button" disabled={busy} onClick={() => void save({ labelId: label.id, archived: !label.archived })}>
            {label.archived ? '恢复' : '归档'}
          </button>
        </form>
      </li>)}</ol>
    </fieldset>)}
  </section>;
}
