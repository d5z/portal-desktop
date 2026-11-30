import { useState } from 'react';
import { workDraftFromSentence, workDraftMissing, type WorkBoardData, type WorkDispatchDraft } from '../models/work-board';
import styles from './work-board.module.scss';

/** What the task was sent without, said under the box. Nothing here holds the task back. */
const left = {
  owner: '没说谁来做，先放在待认领',
  criteria: '没说做到什么算完，加上标准才能开工',
  workdir: '没说在哪个目录里做，还没有开工',
} satisfies Record<ReturnType<typeof workDraftMissing>[number], string>;

export interface WorkDispatched { id: string; title: string; missing: ReturnType<typeof workDraftMissing> }

/**
 * One sentence in, a task out. The task exists the moment the sentence is sent: nothing is confirmed first. What the
 * sentence left out is said under the box, and the card of the new task is where it is changed or cancelled.
 */
export function WorkDispatch({ data, projectId, busy, placeholder = '一句话说清：让谁做什么，做到什么算完', initialSentence = '', initialSent, onDispatch, onOpen }: {
  data: Pick<WorkBoardData, 'people' | 'projects'>; projectId: string; busy: boolean;
  /** What the empty box shows. Before there is any task it is a whole sentence to copy from. */
  placeholder?: string;
  initialSentence?: string; initialSent?: WorkDispatched;
  /** Makes the task and answers its ID. */
  onDispatch: (draft: WorkDispatchDraft) => Promise<string | undefined>;
  onOpen: (id: string) => void;
}) {
  const [sentence, setSentence] = useState(initialSentence);
  const [sent, setSent] = useState(initialSent);
  return <form className={styles.dispatch} aria-label="一句话派任务" onSubmit={event => {
    event.preventDefault();
    const draft = workDraftFromSentence(sentence, data, projectId);
    if (!draft.title || busy) return;
    void onDispatch(draft).then(id => {
      if (!id) return;
      setSent({ id, title: draft.title, missing: workDraftMissing(draft) });
      setSentence('');
    });
  }}>
    <input aria-label="一句话派任务" value={sentence} maxLength={400} placeholder={placeholder}
      onChange={event => setSentence(event.target.value)} />
    <button type="submit" className={styles.primary} disabled={busy || !sentence.trim()}>派出去</button>
    {sent && <p className={styles.dispatched} role="status">
      已派出：「{sent.title}」。{sent.missing.length > 0 && `${sent.missing.map(key => left[key]).join('；')}。`}
      <button type="button" className={styles.link} onClick={() => onOpen(sent.id)}>打开这张卡，去改或撤</button>
    </p>}
  </form>;
}
