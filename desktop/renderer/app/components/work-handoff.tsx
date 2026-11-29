import { useState } from 'react';
import { workClock, workOwnerLabel, workOwnerReason, type WorkOwnerChoice, type WorkPerson, type WorkTaskView } from '../models/work-board';
import styles from './work-board.module.scss';

/** Change who is responsible: pick a person, a Being or nobody and say why. The reason is required. An executor is not offered: it runs a task and is never responsible for it. */
export function WorkHandoffPanel({ task, people, busy, claim = false, initialReason = '', onSubmit, onClose }: {
  task: WorkTaskView; people: readonly WorkPerson[]; busy: boolean; claim?: boolean; initialReason?: string;
  onSubmit: (person: WorkOwnerChoice, reason: string) => void; onClose: () => void;
}) {
  const current = task.item.owner;
  // A task nobody was named for is already unclaimed, so putting it back there is not offered.
  const held = current || { kind: 'unclaimed' as const, id: undefined };
  const choices = people.filter((person): person is WorkOwnerChoice => person.kind !== 'executor'
    && (person.kind !== held.kind || (person.id || '') !== (held.id || '')));
  const [index, setIndex] = useState(() => Math.max(0, claim ? choices.findIndex(person => person.kind === 'human') : 0));
  const [reason, setReason] = useState(initialReason);
  const person = choices[index];
  const earlier = (task.item.ownerHistory || []).filter(owner => owner.since !== current?.since);
  return <form className={styles.panel} role="dialog" aria-label={`交接「${task.item.title}」`}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}
    onSubmit={event => { event.preventDefault(); if (person && reason.trim() && !busy) onSubmit(person, reason.trim()); }}>
    <p className={styles.panelLead}>现在的负责人：{task.owner}{current?.reason ? `（${workOwnerReason(current.reason)}）` : ''}</p>
    <label>交给谁
      <select autoFocus value={index} disabled={busy} onChange={event => setIndex(Number(event.target.value))}>
        {choices.map((choice, position) => <option key={`${choice.kind}:${choice.id || ''}`} value={position}>
          {choice.kind === 'human' ? '我自己' : choice.kind === 'unclaimed' ? '先放回待认领' : choice.display}
        </option>)}
      </select>
    </label>
    <label>一句理由（必填）
      <input value={reason} maxLength={200} disabled={busy} placeholder="为什么换人，对方接手时要知道什么" onChange={event => setReason(event.target.value)} />
    </label>
    {!!earlier.length && <ul className={styles.panelHistory} aria-label="之前的负责人">
      {earlier.map(owner => <li key={owner.since}>之前：{workOwnerLabel(owner)} · {workClock(owner.since)} 起{owner.reason ? ` · ${workOwnerReason(owner.reason)}` : ''}</li>)}
    </ul>}
    <div className={styles.panelActions}>
      <button type="button" disabled={busy} onClick={onClose}>不换了</button>
      <button type="submit" className={styles.primary} disabled={busy || !person || !reason.trim()}>{claim && person?.kind === 'human' ? '接手' : '交接'}</button>
    </div>
  </form>;
}
