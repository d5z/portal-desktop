import { useState } from 'react';
import { workDraftFromSentence, workDraftMissing, type WorkBoardData, type WorkDispatchDraft } from '../models/work-board';
import styles from './work-board.module.scss';

const workdirs = [['project', '用项目目录'], ['isolated', '单独开一个空目录'], ['none', '不需要目录（不是写代码的事）']] as const;

/**
 * One sentence in, a confirmation card out. Nothing is sent until the reader has seen who does it,
 * how it counts as finished, and whether it has a working directory.
 */
export function WorkDispatch({ data, projectId, busy, initialSentence = '', initialDraft, onDispatch }: {
  data: Pick<WorkBoardData, 'people' | 'projects'>; projectId: string; busy: boolean;
  initialSentence?: string; initialDraft?: WorkDispatchDraft;
  onDispatch: (draft: WorkDispatchDraft) => Promise<boolean>;
}) {
  const [sentence, setSentence] = useState(initialSentence);
  const [draft, setDraft] = useState(initialDraft);
  const update = (fields: Partial<WorkDispatchDraft>) => setDraft(current => current && { ...current, ...fields });
  if (!draft) return <form className={styles.dispatch} aria-label="一句话派任务" onSubmit={event => {
    event.preventDefault();
    if (sentence.trim()) setDraft(workDraftFromSentence(sentence, data, projectId));
  }}>
    <input aria-label="一句话派任务" value={sentence} maxLength={400} placeholder="一句话说清：让谁做什么，做到什么算完"
      onChange={event => setSentence(event.target.value)} />
    <button type="submit" className={styles.primary} disabled={!sentence.trim()}>先看确认卡</button>
  </form>;

  const missing = workDraftMissing(draft);
  const owner = draft.owner ? data.people.findIndex(person => person.kind === draft.owner!.kind && person.id === draft.owner!.id) : -1;
  return <form className={styles.confirm} aria-label="派任务前确认" onSubmit={event => {
    event.preventDefault();
    if (missing.length || !draft.title.trim() || busy) return;
    void onDispatch(draft).then(sent => { if (sent) { setDraft(undefined); setSentence(''); } });
  }}>
    <p className={styles.confirmLead}>还没有派出去。这是从你那句话里读出来的，改完再派：<q>{sentence}</q></p>
    <label>做什么
      <input value={draft.title} maxLength={200} disabled={busy} onChange={event => update({ title: event.target.value })} />
    </label>
    <label className={styles.must} data-missing={missing.includes('owner') || undefined}>谁来做
      <select value={owner} disabled={busy} aria-invalid={missing.includes('owner') || undefined}
        onChange={event => update({ owner: data.people[Number(event.target.value)] })}>
        <option value={-1} disabled>还没说谁来做</option>
        {data.people.map((person, index) => <option key={`${person.kind}:${person.id || ''}`} value={index}>
          {person.kind === 'human' ? '我自己' : person.kind === 'unclaimed' ? '先不指定（放进待认领）' : person.display}
        </option>)}
      </select>
      {missing.includes('owner') && <small>这句话里没说谁来做。选一个，或先放进待认领。</small>}
    </label>
    <label className={styles.must} data-missing={missing.includes('criteria') || undefined}>怎么算做完
      <textarea rows={Math.max(2, draft.criteria.length)} value={draft.criteria.join('\n')} disabled={busy} placeholder="每行一条，之后按这几条逐条检查"
        aria-invalid={missing.includes('criteria') || undefined} onChange={event => update({ criteria: event.target.value.split('\n') })} />
      {missing.includes('criteria') && <small>这句话里没说做到什么算完。至少写一条，不然之后没法检查。</small>}
    </label>
    <fieldset className={styles.must} data-missing={missing.includes('workdir') || undefined}>
      <legend>有没有工作目录</legend>
      {workdirs.map(([value, label]) => <label key={value}>
        <input type="radio" name="work-dispatch-workdir" checked={draft.workdir === value} disabled={busy} onChange={() => update({ workdir: value })} />{label}
      </label>)}
      {draft.workdir === 'project' && <select aria-label="项目目录" value={draft.projectId} disabled={busy}
        aria-invalid={!draft.projectId || undefined} onChange={event => update({ projectId: event.target.value })}>
        <option value="" disabled>选一个项目</option>
        {data.projects.map(project => <option key={project.id} value={project.id}>{project.name} · {project.directory}</option>)}
      </select>}
      {missing.includes('workdir') && <small>{draft.workdir === 'project'
        ? (data.projects.length ? '还没选是哪个项目的目录。' : '还没有项目。先添加一个项目目录，或改选另外两项。')
        : '这句话里没说在哪个目录里做。三选一。'}</small>}
    </fieldset>
    <details className={styles.confirmMore}>
      <summary>目标和非目标（可以不填）</summary>
      <label>目标<input value={draft.goal} maxLength={400} disabled={busy} onChange={event => update({ goal: event.target.value })} /></label>
      <label>非目标<textarea rows={2} value={draft.nonGoals} disabled={busy} placeholder="每行一条：这次明确不做什么" onChange={event => update({ nonGoals: event.target.value })} /></label>
    </details>
    <div className={styles.panelActions}>
      <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>先不派，回去改那句话</button>
      <button type="submit" className={styles.primary} disabled={busy || !!missing.length || !draft.title.trim()}>派出去</button>
    </div>
  </form>;
}
