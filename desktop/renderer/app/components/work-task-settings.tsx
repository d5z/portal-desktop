import { useEffect, useState } from 'react';
import { workPhasePresets, type WorkPhase, type WorkTaskSettings } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import styles from './work.module.scss';

export function WorkTaskSettingsPanel({ work }: { work: WorkModel }) {
  const [settings, setSettings] = useState<WorkTaskSettings>();
  const [phases, setPhases] = useState<WorkPhase[]>([]);
  const [defaultId, setDefaultId] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'phases' | 'labels'>('phases');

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
  const preset = (key: keyof typeof workPhasePresets) => {
    setPhases(structuredClone(workPhasePresets[key]));
    setDefaultId(workPhasePresets[key][0].id);
    setMapping({});
  };
  return <section className={styles.planSettings}>
    <nav aria-label="Plan 设置">
      <button type="button" aria-pressed={tab === 'phases'} onClick={() => setTab('phases')}>工作阶段</button>
      <button type="button" aria-pressed={tab === 'labels'} onClick={() => setTab('labels')}>标签</button>
    </nav>
    {!settings && !error && <p role="status">{work.endpoint ? '正在读取 Plan 设置…' : '请先连接 Being。'}</p>}
    {error && <div role="alert"><p>{error}</p><button type="button" disabled={busy} onClick={() => {
      setError(''); void load().catch(error => setError(error.message));
    }}>重新读取设置</button></div>}
    {settings && (tab === 'phases' ? <section aria-label="工作阶段">
      <div className={styles.propertyActions}>
        <button type="button" disabled={busy} onClick={() => preset('simple')}>简洁预设</button>
        <button type="button" disabled={busy} onClick={() => preset('engineering')}>研发预设</button>
      </div>
      <ol>{phases.map((phase, index) => <li key={phase.id}>
        <input type="color" aria-label={phase.name + '颜色'} value={phase.color} onChange={event =>
          setPhases(phases.map(row => row.id === phase.id ? { ...row, color: event.target.value } : row))} />
        <input aria-label={`阶段名称 ${index + 1}`} value={phase.name} maxLength={40} onChange={event =>
          setPhases(phases.map(row => row.id === phase.id ? { ...row, name: event.target.value } : row))} />
        <button type="button" disabled={index === 0 || busy} onClick={() => arrange(index, -1)} aria-label={`上移 ${phase.name}`}>↑</button>
        <button type="button" disabled={index === phases.length - 1 || busy} onClick={() => arrange(index, 1)} aria-label={`下移 ${phase.name}`}>↓</button>
        <button type="button" disabled={busy} onClick={() => {
          setPhases(phases.filter(row => row.id !== phase.id));
          if (defaultId === phase.id) setDefaultId('');
        }} aria-label={`移除 ${phase.name}`}>移除</button>
      </li>)}</ol>
      <button type="button" disabled={busy} onClick={() => setPhases([...phases, { id: crypto.randomUUID(), name: '', color: '#64748b' }])}>添加阶段</button>
      <label>新任务默认阶段<select value={defaultId} onChange={event => setDefaultId(event.target.value)}>
        <option value="">无阶段</option>{phases.map(row => <option key={row.id} value={row.id}>{row.name || '未命名'}</option>)}
      </select></label>
      {removed.map(phase => <label key={phase.id}>「{phase.name}」有 {counts[phase.id]} 条任务，迁移到
        <select aria-label={`迁移 ${phase.name}`} value={mapping[phase.id] ?? '__choose'} onChange={event => setMapping({ ...mapping, [phase.id]: event.target.value })}>
          <option value="__choose" disabled>选择目标</option><option value="">无阶段</option>
          {phases.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </label>)}
      <button type="button" disabled={busy || phases.some(row => !row.name.trim()) || removed.some(row => mapping[row.id] === undefined)}
        onClick={() => void save({ phases, defaultPhaseId: defaultId, migrations })}>{removed.length ? '确认迁移并保存' : '保存阶段'}</button>
    </section> : <section aria-label="标签设置">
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
    </section>)}
  </section>;
}
