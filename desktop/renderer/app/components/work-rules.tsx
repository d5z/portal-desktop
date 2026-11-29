import { useState, type FormEvent } from 'react';
import { workAgo, workClock, type WorkBoardModel } from '../models/work-board';
import { workSettingRefusals, workTouches, type WorkKeywordTouch, type WorkSettingMeta } from '../models/work-view';
import { WorkAuthRules } from './work-auth-rules';
import { WorkProblemNote } from './work-notices';
import styles from './work-board.module.scss';
import shell from './work.module.scss';

/** The four kinds of thing a keyword stands for, in the order they are shown. Each goes by its one name, the same the cards, the rules and the updates use. */
const kinds: readonly (readonly [WorkKeywordTouch, string])[] = (['irreversible', 'outward', 'spend', 'others'] as const).map(touch => [touch, workTouches[touch]]);
/** Who made a change, as the start of a sentence. */
const who = { human: '你', being: 'Being ', system: '系统' } as const;
const day = 24 * 60 * 60_000;

/** Within a day it says how long ago, after that the date. The exact time is in the title. */
function When({ at, now }: { at: number; now: number }) {
  return <time dateTime={new Date(at).toISOString()} title={workClock(at)}>{now - at < day ? workAgo(at, now) : workClock(at)}</time>;
}

/**
 * The way into 「规则与设置」, in the header of the Work page. A dot says the Being changed something the reader has not
 * seen, and the spoken label says how many. Pressed while the panel is open, it goes back to the tasks.
 */
export function WorkRulesEntry({ board }: { board: WorkBoardModel }) {
  const unseen = board.unseen;
  return <button type="button" className={shell.rulesEntry} aria-current={board.rulesOpen ? 'page' : undefined}
    aria-label={unseen ? `规则与设置，有 ${unseen} 处 Being 改的设置你还没看` : undefined}
    onClick={() => { if (board.rulesOpen) board.closeRules(); else void board.openRules(); }}>
    规则与设置{!!unseen && <span className={shell.rulesDot} aria-hidden="true" />}
  </button>;
}

/** What the forms of the panel start with. Only the tests give it: a form on a page starts empty. */
export interface WorkRulesInitial {
  setting?: { key: string; value: string; reason?: string };
  removing?: { touch: WorkKeywordTouch; word: string; reason?: string };
  adding?: { touch: WorkKeywordTouch; word: string };
}

/**
 * One setting: what it is now, its default and its range, and a box to change it. A smaller number goes through as it
 * is. A larger one is a loosening and needs a sentence that says why: until there is one the button cannot be pressed,
 * and the line under it says so in the words the task service would refuse with.
 */
function Setting({ meta, value, busy, initial, onChange }: {
  meta: WorkSettingMeta; value: number; busy: boolean; initial?: { value: string; reason?: string }; onChange: (value: number, reason: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(initial?.value || '');
  const [reason, setReason] = useState(initial?.reason || '');
  const next = draft.trim() ? Number(draft) : undefined;
  const inRange = next !== undefined && Number.isFinite(next) && next >= meta.min && next <= meta.max;
  const larger = inRange && next > value;
  const stopped = next === undefined ? '' : !inRange ? workSettingRefusals.range(meta)
    : next === value ? `现在就是 ${value} ${meta.unit}，不用改。` : larger && !reason.trim() ? workSettingRefusals.loosened(meta, value, next) : '';
  return <li>
    <p className={styles.settingLine}><strong>{meta.label}：{value} {meta.unit}</strong>
      <span className={styles.meta}>默认 {meta.initial} {meta.unit}，可调 {meta.min} 到 {meta.max} {meta.unit}</span></p>
    <form className={styles.inline} onSubmit={event => {
      event.preventDefault();
      if (next === undefined || stopped || busy) return;
      void onChange(next, larger ? reason.trim() : '').then(changed => { if (changed) { setDraft(''); setReason(''); } });
    }}>
      <input type="number" step="any" inputMode="decimal" aria-label={`把「${meta.label}」改成多少${meta.unit}`} placeholder={`改成多少${meta.unit}`}
        value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
      {larger && <input aria-label={`为什么把「${meta.label}」调大（必填）`} placeholder="为什么调大（必填）" value={reason} maxLength={1000} disabled={busy}
        onChange={event => setReason(event.target.value)} />}
      <button type="submit" disabled={busy || next === undefined || !!stopped}>改成这个数</button>
    </form>
    {stopped && <p className={styles.hint} role="status">{stopped}</p>}
  </li>;
}

/**
 * The words of one kind. Each word is a small block that can be removed, and the box at the end adds one. Removing a
 * word lets more through without asking, so it needs a sentence that says why; adding one needs none.
 *
 * What a block holds is what a person or the Being typed, not wording of this page: it is marked `data-slot="keyword"`,
 * so a reading of the page's own words can leave it out, together with its echo in the name of the block's button.
 */
function Keywords({ touch, title, words, busy, initial, onAdd, onRemove }: {
  touch: WorkKeywordTouch; title: string; words: readonly string[]; busy: boolean; initial?: WorkRulesInitial;
  onAdd: (word: string) => Promise<boolean>; onRemove: (word: string, reason: string) => Promise<boolean>;
}) {
  const [word, setWord] = useState(initial?.adding?.touch === touch ? initial.adding.word : '');
  const [removing, setRemoving] = useState(initial?.removing?.touch === touch ? initial.removing.word : undefined);
  const [reason, setReason] = useState(initial?.removing?.touch === touch && initial.removing.reason || '');
  const adding = word.trim();
  const known = !!adding && words.includes(adding);
  const submit = (event: FormEvent, send: () => Promise<boolean>, clear: () => void) => {
    event.preventDefault();
    if (!busy) void send().then(done => { if (done) clear(); });
  };
  return <section className={styles.keywordGroup} aria-labelledby={`work-keywords-${touch}`}>
    <h4 id={`work-keywords-${touch}`}>{title}<span className={styles.meta}>{words.length} 个词</span></h4>
    {words.length ? <ul className={styles.keywords} aria-label={`「${title}」的关键词`}>
      {words.map(row => <li key={row}><span data-slot="keyword">{row}</span>
        <button type="button" disabled={busy} aria-label={`删掉「${row}」`} aria-expanded={removing === row}
          onClick={() => { setReason(''); setRemoving(removing === row ? undefined : row); }}><span aria-hidden="true">×</span></button>
      </li>)}
    </ul> : <p className={styles.empty}>这一类还没有词，Being 派出去的活不会因为这一类先问你。在下面加第一个。</p>}
    {removing !== undefined && words.includes(removing) && <form className={styles.panel} aria-label={`删掉「${removing}」`}
      onKeyDown={event => { if (event.key === 'Escape') setRemoving(undefined); }}
      onSubmit={event => { if (reason.trim()) submit(event, () => onRemove(removing, reason.trim()), () => { setRemoving(undefined); setReason(''); }); else event.preventDefault(); }}>
      <label>为什么删掉「{removing}」（必填）
        <input autoFocus aria-label={`为什么删掉「${removing}」（必填）`} value={reason} maxLength={1000} disabled={busy} onChange={event => setReason(event.target.value)} />
      </label>
      <p className={styles.hint}>{workSettingRefusals.removed(removing)}</p>
      <div className={styles.panelActions}>
        <button type="button" disabled={busy} onClick={() => setRemoving(undefined)}>不删了</button>
        <button type="submit" className={styles.primary} disabled={busy || !reason.trim()}>删掉这个词</button>
      </div>
    </form>}
    <form className={styles.inline} onSubmit={event => { if (adding && !known) submit(event, () => onAdd(adding), () => setWord('')); else event.preventDefault(); }}>
      <input aria-label={`给「${title}」加一个词`} placeholder="加一个词" value={word} maxLength={80} disabled={busy} onChange={event => setWord(event.target.value)} />
      <button type="submit" disabled={busy || !adding || known}>加上</button>
    </form>
    {known && <p className={styles.hint} role="status">「{adding}」已经在这一类里了。</p>}
  </section>;
}

/**
 * 「规则与设置」: what the Being keeps to when it works for the reader, in three blocks whose order is fixed. First the
 * words that make it ask before a dispatch starts, then how far it may go with nobody looking, then the things the
 * reader has told it to settle by itself. What the Being changed and the reader had not seen is marked for as long as
 * the panel is open.
 */
export function WorkRulesPanel({ board, now, initial }: { board: WorkBoardModel; now: number; initial?: WorkRulesInitial }) {
  const view = board.settings, { busy, fresh } = board;
  const fields = (reason: string | null, at: number) => <span className={styles.meta}> · <When at={at} now={now} /> · {reason ? `理由：${reason}` : '没写理由'}</span>;
  const mark = (id: string) => fresh.has(id) && <strong className={styles.freshMark}>你还没看过</strong>;
  return <article className={styles.rules} aria-labelledby="work-rules-title">
    <header className={styles.detailHead}>
      <h2 id="work-rules-title" tabIndex={-1}>规则与设置</h2>
      <p className={styles.hint}>Being 替你做事时守的规矩：什么时候先问你，没人看的时候能跑多远，哪些事你已经让它自己定。</p>
      <div className={styles.detailActions}><button type="button" onClick={() => board.closeRules()}>回到任务</button></div>
    </header>
    {board.mode === 'live' && board.settingsProblem && <WorkProblemNote problem={board.settingsProblem}>
      <button type="button" disabled={busy} onClick={() => void board.retry()}>再试一次</button>
    </WorkProblemNote>}
    {!view ? !board.settingsProblem && <p className={styles.empty} role="status">正在读规则与设置…</p> : <>
      {!!fresh.size && <p className={styles.hint} role="status">有 {fresh.size} 处是 Being 改的，你之前没看过。下面标了「你还没看过」。</p>}

      <section className={styles.section} aria-labelledby="work-rules-ask" data-section="ask">
        <header>
          <h3 id="work-rules-ask">什么时候先问你</h3>
          <p>Being 派出去的活里出现这些词，开工前会先问你。你自己点「派出去」「开始执行」或「再执行一轮」开的工，不会被问。</p>
        </header>
        {kinds.map(([touch, title]) => <Keywords key={touch} touch={touch} title={title} words={view.keywords[touch] || []} busy={busy} initial={initial}
          onAdd={word => board.changeKeyword(touch, word, 'added')} onRemove={(word, reason) => board.changeKeyword(touch, word, 'removed', reason)} />)}
        <h4 className={styles.subTitle}>最近改过的词</h4>
        {view.keywordChanges.length ? <ol className={styles.changes} aria-label="最近改过的词">
          {[...view.keywordChanges].reverse().map(row => {
            const kind = kinds.find(([touch]) => touch === row.touch)?.[1] || '别的';
            return <li key={row.id} data-fresh={fresh.has(row.id) || undefined}>
              {mark(row.id)}{who[row.by]}{row.change === 'added' ? `在「${kind}」里加了「${row.word}」` : `从「${kind}」里删了「${row.word}」`}{fields(row.reason, row.at)}
            </li>;
          })}
        </ol> : <p className={styles.empty}>还没有人改过这些词，现在是一开始的那一套。</p>}
      </section>

      <section className={styles.section} aria-labelledby="work-rules-reach" data-section="reach">
        <header>
          <h3 id="work-rules-reach">Being 自己能跑多远</h3>
          <p>没人看着的时候，Being 最多自己做到哪一步。调小马上生效；调大是放宽，要写一句为什么。</p>
        </header>
        <ul className={styles.settingsList} aria-label="三个数">
          {Object.entries(view.meta).map(([key, meta]) => <Setting key={key} meta={meta} value={view.settings[key]} busy={busy}
            initial={initial?.setting?.key === key ? initial.setting : undefined} onChange={(value, reason) => board.changeSetting(key, value, reason)} />)}
        </ul>
        <div className={styles.detailActions}>
          <button type="button" disabled={busy || !view.revert} onClick={() => void board.revertSetting()}>撤回上一次改动</button>
          <span className={styles.hint}>{view.revert && view.meta[view.revert.key]
            ? `会把「${view.meta[view.revert.key].label}」从 ${view.revert.from} ${view.meta[view.revert.key].unit}改回 ${view.revert.to} ${view.meta[view.revert.key].unit}。只撤回你自己最近改的那一次。`
            : '现在没有可以撤回的改动。'}</span>
        </div>
        <h4 className={styles.subTitle}>最近改过的数</h4>
        {view.changes.length ? <ol className={styles.changes} aria-label="最近改过的数">
          {[...view.changes].reverse().map(row => {
            const meta = view.meta[row.key];
            return <li key={row.id} data-fresh={fresh.has(row.id) || undefined}>
              {mark(row.id)}{who[row.by]}把「{meta?.label || '一项设置'}」从 {row.from} {meta?.unit}改成 {row.to} {meta?.unit}{fields(row.reason, row.at)}
            </li>;
          })}
        </ol> : <p className={styles.empty}>这三个数还没有人改过，现在都是默认值。</p>}
        <h4 className={styles.subTitle}>Being 自己登记的项目目录</h4>
        <p className={styles.hint}>Being 登记目录不用先问你，登记了就和你加的项目目录一样算数。这里列出来，是让你知道它登记了哪些、为什么。</p>
        {view.projects.length ? <ol className={styles.changes} aria-label="Being 自己登记的项目目录">
          {[...view.projects].reverse().map(row => <li key={row.id} data-fresh={fresh.has(row.id) || undefined}>
            {mark(row.id)}{who[row.by]}登记了 {row.directory}{fields(row.reason, row.at)}
          </li>)}
        </ol> : <p className={styles.empty}>Being 还没有自己登记过项目目录。它登记了，这里会多一行。</p>}
      </section>

      <WorkAuthRules rules={view.rules} projects={board.data.projects} busy={busy} onRevoke={rule => void board.revokeRule(rule)} />
    </>}
  </article>;
}
