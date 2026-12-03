import { useEffect, useRef, useState } from 'react';
import { WorkGraph } from './work-graph';
import { Dialog } from './dialog';
import { Icon } from '../icons/icon';
import styles from './work-plan.module.scss';
import card from './agent-plan.module.scss';

type Question = { question: string; detail?: string; options: string[] };
type Step = { title: string; instruction: string; executor: string; after: number };
type Criterion = { title: string; detail?: string; method?: 'agent' | 'human'; evidence?: string; required?: boolean };
type Plan = { title: string; summary: string; kind: 'task' | 'goal'; reviewer?: string; constraints?: string; criteria?: (string | Criterion)[]; questions: Question[]; steps: Step[] };
type RowEditor = { kind: 'step'; index: number; value: Step } | { kind: 'criterion'; index: number; value: Criterion };
const executors: Record<string, string> = { '': '由 Being 选择', internal: '内置执行器', codex: 'Codex', deepseek: 'DeepSeek Harness' };

// Older conversations used one string per criterion.
export function readWorkPlan(text: string): Plan | undefined {
  let plan: Plan;
  try { plan = JSON.parse(text); } catch { return; }
  if (!plan || !['task', 'goal'].includes(plan.kind) || typeof plan.title !== 'string' || !plan.title.trim() ||
    (plan.criteria !== undefined && (!Array.isArray(plan.criteria) || !plan.criteria.every(c => typeof c === 'string' ||
      c && typeof c.title === 'string' && [c.detail, c.evidence].every(value => value === undefined || typeof value === 'string') &&
      (c.method === undefined || c.method === 'agent' || c.method === 'human') && (c.required === undefined || typeof c.required === 'boolean')))) ||
    (plan.reviewer !== undefined && typeof plan.reviewer !== 'string') || (plan.constraints !== undefined && typeof plan.constraints !== 'string') || typeof plan.summary !== 'string' || !Array.isArray(plan.questions) || plan.questions.length > 3 ||
    !plan.questions.every(q => q && typeof q.question === 'string' && (q.detail === undefined || typeof q.detail === 'string') && Array.isArray(q.options) &&
      q.options.length && q.options.every(o => typeof o === 'string' && o.trim())) ||
    !Array.isArray(plan.steps) || !plan.steps.every((s, i) => s && typeof s.title === 'string' &&
      typeof s.instruction === 'string' && typeof s.executor === 'string' && Number.isInteger(s.after) && s.after >= 0 && s.after <= i)) return;
  return plan;
}

export function WorkPlanLoading() {
  return <section data-work-plan="" data-inline="true" className={styles.plan} aria-label="Being 工作计划">
    <header className={styles.loadingHead}>
      <strong><Icon name="sparkles" width="16" height="16" />执行计划</strong>
      <span role="status">正在整理执行步骤…</span>
    </header>
    <div className={styles.skeleton} aria-hidden="true">
      <div className={styles.skeletonSummary}><span /><span /></div>
      <div className={styles.skeletonSteps}><span /><span /><span /></div>
    </div>
  </section>;
}

export function WorkPlan({ plan, prepare, send, manual = false, available, scope, proposalSeq, submitted }: {
  plan: Plan; scope?: () => string; prepare?: (message: string) => void | Promise<void>; send?: (message: string) => Promise<void>;
  manual?: boolean; available?: string[]; proposalSeq?: number; submitted?: boolean;
}) {
  const [view, setView] = useState<'card' | 'editor' | 'dismissed'>(!manual && plan.steps.length ? 'card' : 'editor');
  const viewTarget = useRef<HTMLButtonElement>(null);
  const lastView = useRef(view);
  useEffect(() => {
    if (view !== lastView.current) viewTarget.current?.focus({ preventScroll: true });
    lastView.current = view;
  }, [view]);
  const [fullSummary, setFullSummary] = useState(false);
  const [editingOverview, setEditingOverview] = useState(false);
  const [title, setTitle] = useState(plan.title);
  const [summary, setSummary] = useState(plan.summary);
  const [steps, setSteps] = useState(() => plan.steps.map(step => ({ ...step, included: manual })));
  const [criteria, setCriteria] = useState<Criterion[]>(() => (plan.criteria || []).map(c => typeof c === 'string' ? { title: c } : c));
  const [editor, setEditor] = useState<RowEditor>();
  const [canvas, setCanvas] = useState(false);
  const [answers, setAnswers] = useState(() => plan.questions.map(() => ({ value: '', custom: false })));
  const [scopeOpen, setScopeOpen] = useState(true);
  const [stepsOpen, setStepsOpen] = useState(manual || !plan.questions.length || (!send && !prepare));
  const [tab, setTab] = useState(0);
  const stepsToggle = useRef<HTMLButtonElement>(null);
  const [reviewer, setReviewer] = useState(plan.reviewer || '');
  const [note, setNote] = useState(plan.constraints || '');
  const [start, setStart] = useState(false);
  const [receipt, setReceipt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setReceipt(''); }, [title, summary, steps, criteria, answers, note, start, reviewer]);
  const kind = plan.kind === 'goal' ? '目标' : '任务';
  const standalone = plan.kind === 'task' && !manual && !steps.length && editor?.kind !== 'step';
  const included = steps.filter(s => s.included);
  const missing = included.find(s => s.after && !steps[s.after - 1].included);
  const valid = !!title.trim() && (!steps.length || included.length > 0) && !missing && included.every(s => s.title.trim() && s.instruction.trim());
  const incompleteGoal = !manual && plan.kind === 'goal' && (!summary.trim() || !steps.length || !criteria.some(c => c.title.trim()));
  const sent = !!submitted || receipt === '已提交，等待工作回执';
  const question = plan.questions[tab];
  const answered = answers.filter(answer => answer.value.trim()).length;
  const answerQuestion = (value: string, custom: boolean) => setAnswers(answers.map((answer, i) => i === tab ? { value, custom } : answer));
  const names = { ...executors, ...Object.fromEntries([...steps.map(s => s.executor), ...(available || [])].filter(id => id && !executors[id]).map(id => [id, id])) };
  const submit = async (direct: boolean) => {
    const accept = direct ? send : prepare;
    if (!accept || !valid || busy || sent) return;
    const discussion = !direct && !send && !manual;
    const decisions = plan.questions.map((q, i) => [q.question, q.detail, '可选：' + q.options.join(' ／ '),
      !answers[i].value.trim() ? '已跳过' : (answers[i].custom ? '自定义：' : '已选：') + answers[i].value.trim()].filter(Boolean).join('\n'));
    const stepText = (s: Step, i: number) =>
      `${i + 1}. ${s.title}｜${names[s.executor]}｜${s.after ? '等待步骤 ' + s.after : '可独立开始'}\n${s.instruction}`;
    const reference = scope?.();
    const message = [discussion ? `围绕这份草案继续讨论「${title.trim()}」。${reference || ''} 请把可单独采纳的变更做成建议供我选择。` : incompleteGoal ? `/work 请为目标「${title.trim()}」补全预期成果、可派发的任务、依赖与验收标准，返回完整计划供我确认。${reference || ''}` : reference ? `/work 我已确认 ${reference} 的执行编排：${title.trim()}`
      : '/work 我已确认以下' + kind + '方案，请按此创建：' + title.trim(), reference && '【编排对象】\n' + kind, standalone ? '【任务交付】\n' + (summary.trim() || title.trim()) : summary.trim(),
      decisions.length && '【范围选择】\n' + decisions.join('\n\n'),
      !standalone && '【纳入的步骤】\n' + (steps.length ? steps.flatMap((s, i) => s.included ? [stepText(s, i)] : []).join('\n\n') : '由 Being 根据预期结果安排。'),
      included.length < steps.length && '【未纳入的步骤】\n' + steps.flatMap((s, i) => s.included ? [] : [stepText(s, i)]).join('\n\n'),
      criteria.length && '【验收标准】\n' + criteria.map((c, i) => [
        `C${i + 1} ${c.title}（${c.required === false ? '可选' : '必选'}，${c.method === 'human' ? '人工确认' : '按证据核验'}）`,
        c.detail, c.evidence && '通过条件：' + c.evidence,
      ].filter(Boolean).join('\n')).join('\n\n'), note.trim() && '【执行约束与补充说明】\n' + note.trim(),
      reviewer && '【审核方式】\n' + (reviewer === 'human' ? '人工审核' : reviewer === 'being' ? 'Being 自动验收' : names[reviewer] || reviewer),
      !discussion && !incompleteGoal && '【执行方式】\n' + (start ? '按这个方案开工。' : '先建成待办，等我确认后再开工。'),
      !discussion && !incompleteGoal && proposalSeq && '【原方案消息】\n' + proposalSeq].filter(Boolean).join('\n\n');
    setBusy(true);
    setError('');
    try {
      await accept(message);
      setScopeOpen(false);
      setReceipt(direct ? '已提交，等待工作回执' : '已放入对话草稿');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  const columns: number[][] = [], ranks: number[] = [], links: [number, number][] = [];
  steps.forEach((step, index) => {
    const rank = step.after ? ranks[step.after - 1] + 1 : 0;
    ranks.push(rank);
    (columns[rank] ??= []).push(index);
    if (step.after) links.push([step.after - 1, index]);
  });
  const editStep = (i: number) => setEditor({ kind: 'step', index: i, value: steps[i] || { title: '', instruction: '', after: 0, executor: '' } });
  const editCriterion = (i: number) => setEditor({ kind: 'criterion', index: i, value: criteria[i] || { title: '' } });
  const saveRow = () => {
    if (!editor) return;
    if (editor.kind === 'step') {
      const next = [...steps];
      next[editor.index] = { ...editor.value, title: editor.value.title.trim(), instruction: editor.value.instruction.trim(), included: next[editor.index]?.included ?? true };
      setSteps(next);
    } else {
      const next = [...criteria]; next[editor.index] = { ...editor.value, title: editor.value.title.trim() }; setCriteria(next);
    }
    setEditor(undefined);
  };
  const rowForm = editor && <form className={manual ? undefined : styles.inlineEditor} aria-label={editor.kind === 'step' ? '编辑执行步骤' : '编辑验收标准'}
      onKeyDown={e => { if (!manual && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditor(undefined); } }} onSubmit={e => { e.preventDefault(); saveRow(); }}>
        {manual && <header className={styles.modalHead}><strong>{editor.kind === 'step' ? '编辑执行步骤' : '编辑验收标准'}</strong><button type="button" aria-label="关闭编辑" onClick={() => setEditor(undefined)}>×</button></header>}
        <div className={styles.planBody}>{editor.kind === 'step' ? <>
          <label>步骤名称<input aria-label="步骤名称" autoFocus required value={editor.value.title} onChange={e => setEditor({ ...editor, value: { ...editor.value, title: e.target.value } })} /></label>
          <label>执行指令<textarea aria-label="执行指令" rows={3} required value={editor.value.instruction} onChange={e => setEditor({ ...editor, value: { ...editor.value, instruction: e.target.value } })} /></label>
          <label>执行器<select aria-label="执行器" value={editor.value.executor} onChange={e => setEditor({ ...editor, value: { ...editor.value, executor: e.target.value } })}>
            {Object.entries(names).filter(([id]) => !id || !available || available.includes(id) || editor.value.executor === id).map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></label>
          <label>前置任务<select aria-label="前置任务" value={editor.value.after} onChange={e => setEditor({ ...editor, value: { ...editor.value, after: Number(e.target.value) } })}>
            <option value={0}>独立开始</option>{steps.slice(0, editor.index).map((s, i) => <option value={i + 1} key={i}>{i + 1}. {s.title}</option>)}</select></label>
        </> : <>
          <label>标准标题<input aria-label="标准标题" autoFocus required value={editor.value.title} onChange={e => setEditor({ ...editor, value: { ...editor.value, title: e.target.value } })} /></label>
          <label>补充说明<textarea aria-label="补充说明" rows={2} value={editor.value.detail || ''} onChange={e => setEditor({ ...editor, value: { ...editor.value, detail: e.target.value } })} /></label>
          <label>验证方式<select aria-label="验证方式" value={editor.value.method || 'agent'} onChange={e => setEditor({ ...editor, value: { ...editor.value, method: e.target.value as Criterion['method'] } })}>
            <option value="agent">按交付证据核验</option><option value="human">人工确认</option></select></label>
          <label>通过条件<textarea aria-label="通过条件" rows={3} value={editor.value.evidence || ''} placeholder="什么结果或证据算通过？" onChange={e => setEditor({ ...editor, value: { ...editor.value, evidence: e.target.value } })} /></label>
          <label className={styles.check}><input type="checkbox" checked={editor.value.required !== false} onChange={e => setEditor({ ...editor, value: { ...editor.value, required: e.target.checked } })} />必选标准</label>
        </>}</div>
        <footer>{(editor.kind === 'step' ? editor.index < steps.length : editor.index < criteria.length) && <button type="button" onClick={() => {
          if (editor.kind === 'criterion') setCriteria(criteria.filter((_, i) => i !== editor.index));
          else setSteps(steps.filter((_, i) => i !== editor.index).map(s => ({ ...s, after: s.after === editor.index + 1 ? 0 : s.after > editor.index + 1 ? s.after - 1 : s.after })));
          setEditor(undefined);
        }}>删除此项</button>}
          <button type="button" onClick={() => setEditor(undefined)}>取消</button>
          <button type="button" onClick={saveRow} disabled={!editor.value.title.trim() || (editor.kind === 'step' && !editor.value.instruction.trim())}>保存</button></footer>
    </form>;
  if (sent && !manual) return <section data-work-plan="" className="work-collaboration-receipt" aria-label="Being 工作计划">
    <div className="work-receipt-line"><Icon name="chat-check" width="15" height="15" />
      <strong>{title}</strong><small role="status">{submitted ? '已提交 · 请查看原回执' : receipt}</small>
    </div>
  </section>;
  if (view === 'dismissed') return <section data-work-plan="" className="work-collaboration-receipt" aria-label="Being 工作计划">
    <div className="work-receipt-line"><strong>{title}</strong>
      <button ref={viewTarget} type="button" onClick={() => setView('card')}>恢复计划</button>
    </div>
  </section>;
  if (view === 'card') return <section data-work-plan="" className={card.card} aria-label="Being 工作计划">
    <header>
      <div className={card.meta}><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path transform="translate(6.5 4.5)" d="M0-.55h7q.109 0 .21 .042 .102 .042 .179 .119 .077 .077 .119 .179 .042 .101 .042 .21 0 .109-.042 .21-.042 .102-.119 .179-.077 .077-.179 .119-.101 .042-.21 .042h-7q-.109 0-.21-.042-.102-.042-.179-.119-.077-.077-.119-.179-.042-.101-.042-.21 0-.109 .042-.21 .042-.102 .119-.179 .077-.077 .179-.119 .101-.042 .21-.042zM0 2.95h7q.109 0 .21 .042 .102 .042 .179 .119 .077 .077 .119 .179 .042 .101 .042 .21 0 .109-.042 .21-.042 .102-.119 .179-.077 .077-.179 .119-.101 .042-.21 .042h-7q-.109 0-.21-.042-.102-.042-.179-.119-.077-.077-.119-.179-.042-.101-.042-.21 0-.109 .042-.21 .042-.102 .119-.179 .077-.077 .179-.119 .101-.042 .21-.042zM0 6.45h7q.109 0 .21 .042 .102 .042 .179 .119 .077 .077 .119 .179 .042 .101 .042 .21 0 .109-.042 .21-.042 .102-.119 .179-.077 .077-.179 .119-.101 .042-.21 .042h-7q-.109 0-.21-.042-.102-.042-.179-.119-.077-.077-.119-.179-.042-.101-.042-.21 0-.109 .042-.21 .042-.102 .119-.179 .077-.077 .179-.119 .101-.042 .21-.042z" />
        <circle cx="3.25" cy="4.5" r=".6" /><circle cx="3.25" cy="8" r=".6" /><circle cx="3.25" cy="11.5" r=".6" />
      </svg>计划 · {steps.length} 个步骤</div>
      <h3><button ref={viewTarget} type="button" className={card.title} title="查看计划详情" onClick={() => setView('editor')}>{title}</button></h3>
    </header>
    <ol aria-label="计划步骤">{steps.map((step, i) => <li key={i}>
      <span className={card.number} aria-hidden="true">{i + 1}</span><span>{step.title}</span>
    </li>)}</ol>
    <footer>
      <button type="button" onClick={() => setView('dismissed')}>取消</button>
      <button type="button" className={card.primary} onClick={() => {
        if (send && !incompleteGoal) setStart(true);
        setView('editor');
      }}>{send && !incompleteGoal ? '运行计划' : prepare || send ? '调整计划' : '查看详情'}
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path transform="translate(5.5 3.8)" d="M0 0v8.4l6.5-4.2z" /></svg>
      </button>
    </footer>
  </section>;
  return <section data-work-plan="" data-inline={!manual} data-work-compact={standalone && !question && !criteria.length || undefined}
    className={styles.plan} aria-label="Being 工作计划">
    {!!steps.length && title.trim() && <button ref={viewTarget} type="button" className={styles.previewLink} disabled={!!editor || busy} onClick={() => { setStart(false); setView('card'); }}>预览计划</button>}
    <fieldset className={styles.planBody} disabled={busy || (!prepare && !send)}>
      {!manual && <header className={styles.overviewHead}>
        <div className={styles.overviewTitle}><span className={styles.planMark}><Icon name={plan.kind === 'goal' ? 'rail-goal' : 'rail-work'} width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.6" /></span><h3>{editingOverview ? '编辑' + kind : title}</h3></div>
        <button type="button" disabled={!!editor || busy || (!prepare && !send)} aria-expanded={editingOverview} onClick={() => setEditingOverview(!editingOverview)}>
          {editingOverview ? '完成编辑' : '编辑' + kind}</button>
      </header>}
      {!manual && !editingOverview && summary && <div className={styles.overviewSummary}>
        <p data-folded={!fullSummary && summary.length > 140}>{summary}</p>
        {summary.length > 140 && <button type="button" aria-expanded={fullSummary} onClick={() => setFullSummary(!fullSummary)}>{fullSummary ? '收起预期结果' : '展开预期结果'}</button>}
      </div>}
      {(manual || editingOverview) && <>
      <label className={styles.planTitle}>{kind}名称<input aria-label="计划标题" value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>预期结果<textarea aria-label="预期结果" rows={3} value={summary} placeholder="完成后应该交付什么？" onChange={e => setSummary(e.target.value)} /></label></>}
      {question && <section className={styles.questionnaire} aria-label="范围选择">
        <button type="button" className={styles.disclosure} aria-expanded={scopeOpen} onClick={() => setScopeOpen(!scopeOpen)}>
          <strong>范围选择</strong><small>已答 {answered}/{plan.questions.length}</small><Icon name="chat-chevron-right" width="14" height="14" />
        </button>
        {scopeOpen ? <>
          <nav aria-label="选择问题">{plan.questions.map((q, i) =>
            <button key={i} type="button" title={q.question} aria-pressed={i === tab} onClick={() => setTab(i)}>
              Q{i + 1}{answers[i].value.trim() && <Icon name="chat-check" width="11" height="11" />}</button>)}
          </nav>
          <div key={tab} className={styles.questionBody}>
            <h4 aria-live="polite">{question.question}</h4>{question.detail && <p>{question.detail}</p>}
            <div className={styles.options}>{question.options.map((option, i) =>
              <button type="button" key={i} aria-pressed={!answers[tab].custom && answers[tab].value === option}
                onClick={() => answerQuestion(option, false)}>
                <span className={styles.choiceMark} aria-hidden="true">{!answers[tab].custom && answers[tab].value === option && <Icon name="chat-check" width="12" height="12" />}</span>{option}
              </button>)}
              <label data-custom={answers[tab].custom && !!answers[tab].value.trim()}><Icon name="chat-edit" width="15" height="15" />
                <input aria-label="自定义答案" placeholder="或自己输入…" value={answers[tab].custom ? answers[tab].value : ''}
                  onChange={e => answerQuestion(e.target.value, true)} /></label>
            </div>
          </div>
          <div className={styles.questionNext}><button type="button" disabled={!answers[tab].value.trim()}
            onClick={() => {
              if (tab < plan.questions.length - 1) { setTab(tab + 1); return; }
              setScopeOpen(false);
              setStepsOpen(true);
              stepsToggle.current?.focus({ preventScroll: true });
            }}>
            {tab < plan.questions.length - 1 ? '下一题 · Q' + (tab + 2) : '完成范围选择'}<Icon name="chat-chevron-right" width="13" height="13" />
          </button></div>
        </> : answered > 0 && <ul className={styles.answerList}>{answers.map((answer, i) => answer.value.trim() && <li key={i}>
          <button type="button" title={plan.questions[i].question} onClick={() => { setTab(i); setScopeOpen(true); }}>
            <small>Q{i + 1}</small>{answer.value}
          </button></li>)}</ul>}
      </section>}
      {standalone && <button type="button" disabled={!!editor} onClick={() => { setStepsOpen(true); editStep(0); }}>＋ 添加执行步骤</button>}
      {!standalone && <section aria-label="执行步骤">
        <header className={styles.stepsHead}>{manual ? <h3>执行步骤</h3> : <button ref={stepsToggle} type="button" className={styles.disclosure} aria-expanded={stepsOpen} disabled={editor?.kind === 'step'} onClick={() => setStepsOpen(!stepsOpen)}>
          <strong>执行步骤</strong><small>{included.length} 项</small><Icon name="chat-chevron-right" width="14" height="14" />
        </button>}
        {stepsOpen && <>
          {!!steps.length && <button type="button" disabled={!!editor} aria-pressed={canvas} onClick={() => setCanvas(!canvas)}>{canvas ? '步骤清单' : '编排画布'}</button>}
          <button type="button" disabled={!!editor} onClick={() => editStep(steps.length)}>＋ 添加步骤</button>
        </>}</header>
        {!stepsOpen && included.length > 0 && <p className={styles.stepPreview}>{included.map(s => s.title).join('、')}</p>}
        {stepsOpen && <>
          {!steps.length ? <p>{incompleteGoal ? '请 Being 按预期成果拆分任务，或在此添加。' : '由 Being 根据预期结果安排执行，也可以自己添加步骤。'}</p> : canvas ? <div className={styles.nodes}>
            <WorkGraph columns={columns} edges={links} label="步骤依赖图" relation="dependency" edgeEnabled={(from, to) => steps[from].included && steps[to].included} renderNode={i =>
              <button type="button" disabled={!!editor} onClick={() => editStep(i)} data-included={steps[i].included}>
                <small>{steps[i].after ? '等待步骤 ' + steps[i].after : '独立开始'}</small><strong>{i + 1}. {steps[i].title}</strong>
                <span>{names[steps[i].executor]}<Icon name="chat-edit" width="13" height="13" /></span>
              </button>} />
          </div> : <ol className={styles.planRows}>{steps.map((s, i) => <li key={i}>
              <input type="checkbox" aria-label={`纳入步骤 ${i + 1} ${s.title}`} checked={s.included}
                onChange={e => setSteps(steps.map((v, n) => n === i ? { ...v, included: e.target.checked } : v))} />
              <button type="button" disabled={!!editor} onClick={() => editStep(i)}><span><strong>{i + 1}. {s.title}</strong><small>{names[s.executor]} · {s.after ? '等待步骤 ' + s.after : '独立开始'}</small></span>
                <Icon name="chat-edit" width="14" height="14" /></button>
              {!manual && editor?.kind === 'step' && editor.index === i && rowForm}
            </li>)}</ol>}
          {!manual && editor?.kind === 'step' && (canvas || editor.index === steps.length) && rowForm}
          {steps.length > 0 && !included.length && <p role="status">至少勾选一个执行步骤，或删除步骤后交给 Being 安排。</p>}
          {missing && <p role="status">「{missing.title}」依赖步骤 {missing.after}，请勾选前置步骤或修改依赖。</p>}
        </>}
      </section>}
      {(criteria.length > 0 || !standalone) && <details open={manual || undefined}>
        <summary onClick={e => { if (editor?.kind === 'criterion') e.preventDefault(); }}>验收标准 <small>{criteria.length} 项</small></summary>
        {criteria.length > 0 && <ol className={styles.planRows}>{criteria.map((c, i) => <li key={i}>
          <small>C{i + 1}</small>
          <button type="button" disabled={!!editor} onClick={() => editCriterion(i)}><strong>{c.title}</strong><small>{c.required === false ? '可选' : '必选'}</small><Icon name="chat-edit" width="14" height="14" /></button>
          {!manual && editor?.kind === 'criterion' && editor.index === i && rowForm}
        </li>)}</ol>}
        {!manual && editor?.kind === 'criterion' && editor.index === criteria.length ? rowForm :
          <button type="button" disabled={!!editor} onClick={() => editCriterion(criteria.length)}>＋ 添加验收标准</button>}
      </details>}
      <details className={styles.planSettings} open={manual || undefined}>
      <summary>{standalone ? '补充要求' : '审核与执行约束'}</summary>
      <label className={styles.reviewSetting}>交付后审核<select aria-label="交付后审核" value={reviewer} onChange={e => setReviewer(e.target.value)}>
        <option value="">沿用项目设置</option><option value="human">人工审核</option><option value="being">Being 自动验收</option>
        {Object.entries(names).filter(([id]) => id && (!available || available.includes(id) || id === reviewer)).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <textarea rows={2} aria-label="执行约束与补充说明" placeholder="例如时间、预算或执行时需遵循的要求" value={note} onChange={e => setNote(e.target.value)} />
      </details>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {receipt === '已放入对话草稿' && <small role="status">{receipt}</small>}
    <footer>{sent ? <>
      <span className={styles.sentReceipt} role="status"><Icon name="chat-check" width="15" height="15" />{submitted ? '已提交 · 请查看原回执' : receipt}</span>
    </> : <>{send && !incompleteGoal && <label><input type="checkbox" disabled={busy || (!prepare && !send)} checked={start} onChange={e => setStart(e.target.checked)} />创建后开工</label>}
      {send && prepare && <button type="button" disabled={!!editor || !valid || busy || receipt === '已放入对话草稿'} onClick={() => void submit(false)}>放入草稿</button>}
      <button type="button" disabled={!!editor || !valid || busy || (!send && !prepare)} onClick={() => void submit(!!send)}>
        {busy ? '正在提交…' : !send ? '放入对话草稿' : incompleteGoal ? '让 Being 完善目标计划' : (start ? '创建并开工' : '创建' + kind)}</button></>}</footer>
    {manual && editor && <Dialog open onClose={() => setEditor(undefined)} className={styles.rowDialog}
      aria-label={editor.kind === 'step' ? '编辑执行步骤' : '编辑验收标准'}>{rowForm}</Dialog>}
  </section>;
}
