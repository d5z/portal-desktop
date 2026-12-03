import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { workLifecycle, type WorkChatSource, type WorkFileDiff, type WorkItem } from '../../../shared/work';
import {
  currentDeliveryVerdict, reviewVerdictLabels, workReviewMaterials, workReviewPlanVersion,
  type DeliveryCheck, type DeliveryContent, type DeliveryItem, type WorkDeliverySummary, type WorkReviewView,
} from '../../../shared/work-review';
import type { WorkModel } from '../models/work';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { LocalFileLink } from '../../shared/components/local-file-link';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import styles from './work.module.scss';
import display from './work-review-display.module.scss';

type Version = WorkReviewView['versions'][number];
type OpenContent = Exclude<DeliveryContent, { kind: 'reference' }>;
type OpenResult = { content: OpenContent; before?: OpenContent; diff?: WorkFileDiff; source?: WorkChatSource };
type Save = (input: Record<string, unknown>) => Promise<boolean>;

export function WorkDeliverySummaryList({ rows, open }: { rows?: WorkDeliverySummary[]; open: (id: string) => void }) {
  if (!rows?.length) return null;
  return <section aria-label="原任务成果"><h3 className={styles.detailSectionTitle}>原任务成果</h3>
    <ul className={styles.reviewList}>{rows.map(row => <li className={styles.reviewLine} key={row.taskId}>
      <button type="button" onClick={() => open(row.taskId)}>{row.title}</button>
      {row.items.map(item => <p key={item.id}>{item.name}{item.adopted ? ' · 当前采用 v' + item.adopted : ''}
        {item.candidate ? ' · 候选 v' + item.candidate : ''}{item.missing ? ' · 未交' : ''}</p>)}
    </li>)}</ul>
  </section>;
}

function FieldForm({ label, children, save, busy }: { label: string; children: ReactNode; save: (data: FormData) => Promise<boolean>; busy: boolean }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    void save(new FormData(form)).then(saved => { if (saved) { form.reset(); const disclosure = form.closest('details'); if (disclosure) disclosure.open = false; } });
  };
  return <details className={styles.reviewDisclosure}><summary>{label}</summary><form onSubmit={submit}>
    <fieldset disabled={busy}>{children}<button type="submit">保存</button></fieldset>
  </form></details>;
}

function ItemDefinition({ item, busy, save }: { item?: DeliveryItem; busy: boolean; save: Save }) {
  return <FieldForm label={item ? '编辑交付约定' : '添加交付项'} busy={busy} save={fields => save({ action: 'item', itemId: item?.id,
    name: fields.get('name'), destination: fields.get('destination'), bundle: fields.get('bundle'), required: !fields.has('optional') })}>
    <label>交付项名称<input name="name" required defaultValue={item?.name} /></label>
    <label>交回位置<input name="destination" required defaultValue={item?.destination || '原任务'} /></label>
    <label>需成套交付时填同组名称<input name="bundle" defaultValue={item?.bundle} /></label>
    <label><input name="optional" type="checkbox" defaultChecked={item?.required === false} /> 可选</label>
  </FieldForm>;
}

function CheckDefinition({ check, items, busy, save }: { check?: DeliveryCheck; items: DeliveryItem[]; busy: boolean; save: Save }) {
  const [assessor, setAssessor] = useState(check?.assessor || 'user');
  return <FieldForm label={check ? '编辑检查口径' : '添加检查项'} busy={busy} save={fields => save({ action: 'check', checkId: check?.id,
    name: fields.get('name'), criterion: fields.get('criterion'), evidence: fields.get('evidence'),
    required: !fields.has('optional'), itemIds: fields.getAll('item'), assessor,
    expectedTool: fields.get('tool'), expectedOutput: fields.get('output') })}>
    <label>检查项名称<input name="name" required defaultValue={check?.name} /></label>
    <label>通过条件<textarea name="criterion" required defaultValue={check?.criterion} /></label>
    <label>证据要求<textarea name="evidence" required defaultValue={check?.evidence} /></label>
    <span>核对这些交付项</span>
    {items.map(row => <label key={row.id}><input name="item" type="checkbox" value={row.id} defaultChecked={check ? check.itemIds.includes(row.id) : items.length === 1} /> {row.name}</label>)}
    <label>由谁检查 <select value={assessor} onChange={event => setAssessor(event.target.value as 'user' | 'being')}>
      <option value="user">本人判定</option><option value="being">允许 Being 根据实际工具输出判定</option>
    </select></label>
    {assessor === 'being' && <><label>实际检查工具<input name="tool" required defaultValue={check?.expectedTool} /></label>
      <label>通过时实际出现的输出<input name="output" required defaultValue={check?.expectedOutput} /></label></>}
    <label><input name="optional" type="checkbox" defaultChecked={check?.required === false} /> 可选</label>
  </FieldForm>;
}

function PublishVersion({ item, task, work, save, busy }: { item: DeliveryItem; task: WorkItem; work: WorkModel; save: Save; busy: boolean }) {
  const [kind, setKind] = useState<DeliveryContent['kind']>('text');
  const [reference, setReference] = useState('');
  const [referenceVersions, setReferenceVersions] = useState<Version[]>([]);
  const [referenceError, setReferenceError] = useState('');
  const [resultId, setResultId] = useState('');
  useEffect(() => {
    setReferenceVersions([]); setReferenceError('');
    if (!reference) return;
    let fresh = true;
    void work.workRequest<WorkReviewView>(`items/${reference}/delivery`).then(value => { if (fresh) setReferenceVersions(value.versions); },
      (error: Error) => { if (fresh) setReferenceError(error.message); });
    return () => { fresh = false; };
  }, [reference, work, work.endpoint]);
  const publish = (form: FormData) => save({ action: 'publish', itemId: item.id, kind, resultId: resultId || undefined,
    staged: form.has('staged'), ...(kind === 'text' ? { text: form.get('content') } : kind === 'file' ? { path: form.get('content') }
      : kind === 'link' ? { url: form.get('content') } : { fromTaskId: reference, fromVersionId: form.get('content') }) });
  const runs = task.executions?.slice().reverse() || [];
  return <FieldForm label="登记交回版本" busy={busy} save={publish}>
    <label>内容<select value={kind} onChange={event => { setKind(event.target.value as DeliveryContent['kind']); setResultId(''); }}>
      <option value="text">正文</option><option value="file">本地文件</option><option value="link">网页链接</option><option value="reference">引用其它工作的版本</option>
    </select></label>
    {kind !== 'reference' && !!runs.length && <label>原执行回执<select value={resultId} onChange={event => setResultId(event.target.value)}>
      <option value="">本人登记</option>{runs.map(row => <option key={row.resultId} value={row.resultId}>{new Date(row.at).toLocaleString()} · {row.executor}</option>)}
    </select></label>}
    {kind === 'text' && <label>实际交回的正文<textarea key={resultId} name="content" required defaultValue={work.snapshot?.results?.entries.find(row => row.id === resultId)?.summary} /></label>}
    {kind === 'link' && <label>网页链接<input type="url" name="content" required /></label>}
    {kind === 'file' && (resultId ? <label>回执的原件<select name="content" required>
      <option value="">选择原件</option>{runs.find(row => row.resultId === resultId)?.files?.map(row => <option key={row.source} value={row.source}>{row.name}</option>)}
    </select></label> : <label>已授权目录中的文件路径<input name="content" required /></label>)}
    {kind === 'reference' && <>
      <label>原任务<select value={reference} onChange={event => setReference(event.target.value)} required>
        <option value="">选择任务</option>{work.snapshot?.items?.filter(row => row.id !== task.id && work.snapshot?.formalDeliveryTaskIds?.includes(row.id))
          .map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
      </select></label>
      {referenceError && <p role="alert">{referenceError}</p>}
      <label>原版本<select name="content" required>
        <option value="">选择版本</option>{referenceVersions.map(row => <option key={row.id} value={row.id}>v{row.number} · {new Date(row.at).toLocaleString()}</option>)}
      </select></label>
    </>}
    <label><input name="staged" type="checkbox" /> 仅作阶段候选</label>
  </FieldForm>;
}

function Preview({ content, openUrl }: { content: OpenContent; openUrl: (url: string) => void }) {
  if (content.kind === 'file') return <div className={display.original}>
    <Icon name="lucide-file-text" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <LocalFileLink path={content.file.path}>{content.file.name}</LocalFileLink>
  </div>;
  if (content.kind === 'link') return <p><button type="button" onClick={() => openUrl(content.url)}>打开网页</button> · 动态链接，内容未固定</p>;
  return <ChatMessageMarkdown className={styles.resultBody} content={content.text} />;
}

function DeliveryLine({ item, review, task, work, save, busy, openUrl, openSource, openVersion }: {
  item: DeliveryItem; review: WorkReviewView; task: WorkItem; work: WorkModel; save: Save; busy: boolean;
  openUrl: (url: string) => void; openSource: (source: WorkChatSource) => void; openVersion?: string;
}) {
  const versions = review.versions.filter(row => row.itemId === item.id);
  const adoption = review.adoptions.filter(row => row.itemId === item.id).at(-1);
  const adopted = versions.find(row => row.id === adoption?.versionId);
  const candidate = versions.filter(row => row.id !== adopted?.id).at(-1);
  const [chosen, setChosen] = useState('');
  const [compare, setCompare] = useState('');
  useEffect(() => { if (openVersion) { setChosen(openVersion); setCompare(''); } }, [openVersion]);
  const [preview, setPreview] = useState<{ key: string; result?: OpenResult; error?: string }>();
  const active = versions.find(row => row.id === chosen) || adopted || versions.at(-1);
  const previewKey = chosen && active ? new URLSearchParams({ version: active.id, ...(compare && { compare }) }).toString() : '';
  const opened = preview?.key === previewKey ? preview.result : undefined;
  const error = preview?.key === previewKey ? preview.error : undefined;
  useEffect(() => {
    if (!previewKey) return;
    let generation = 0;
    const load = async () => {
      const request = ++generation;
      try {
        const result = await work.workRequest<OpenResult>(`items/${task.id}/delivery?${previewKey}`);
        if (request === generation) setPreview({ key: previewKey, result });
      } catch (failure) {
        if (request === generation) setPreview({ key: previewKey, error: (failure as Error).message });
      }
    };
    void load();
    window.addEventListener('beings:work-changed', load);
    return () => { generation++; window.removeEventListener('beings:work-changed', load); };
  }, [previewKey, task.id, work, work.endpoint]);
  const open = (version: Version) => { setChosen(version.id); setCompare(''); };
  const verdict = active && review.verdicts.slice().reverse().find(row => row.versions.length === 1 && row.versions[0] === active.id &&
    row.verdict === 'pass' && review.checks.some(check => check.id === row.checkId &&
      currentDeliveryVerdict(review, check, [active.id], workReviewPlanVersion(task), workReviewMaterials(task))?.id === row.id));
  return <li className={styles.reviewLine}>
    <div className={styles.versionHeading}><strong>{item.name}</strong>
      {adopted && <button type="button" aria-pressed={chosen === adopted.id} onClick={() => open(adopted)}>当前采用 v{adopted.number}</button>}
      {candidate && <button type="button" aria-pressed={chosen === candidate.id} onClick={() => open(candidate)}>
        {candidate.staged ? '阶段候选' : '候选'} v{candidate.number}</button>}
      {!versions.length && <small>{item.required ? '待交回' : '可选'}</small>}
    </div>
    {chosen && active && <div className={styles.reviewPreview}>
      <div className={display.versionTools}>
        {versions.some(row => row.id !== adopted?.id && row.id !== candidate?.id) && <label>查看版本 <select aria-label={item.name + '的版本'} value={active.id} onChange={event => { setChosen(event.target.value); setCompare(''); }}>
          {versions.slice().reverse().map(row => <option key={row.id} value={row.id}>v{row.number}{row.id === adopted?.id ? ' · 当前采用' : row.staged ? ' · 阶段候选' : ''}</option>)}
        </select></label>}
        {versions.length > 1 && <label>比较版本 <select value={compare} onChange={event => setCompare(event.target.value)}>
          <option value="">选择对照版本</option>{versions.filter(row => row.id !== active.id).map(row => <option key={row.id} value={row.id}>v{row.number}</option>)}
        </select></label>}
        <IconButton label="收起版本预览" onClick={() => { setChosen(''); setCompare(''); }}><Icon name="lucide-x" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" /></IconButton>
      </div>
      {error ? <p role="alert">{error}</p> : opened ? <>
        {opened.diff && 'lines' in opened.diff && opened.diff.lines.length ? <pre className={display.diff} aria-label="版本差异">{opened.diff.lines.map((line, index) => {
          const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line);
          if (hunk) return <span key={index} className={display.diffLocation}>原版第 {hunk[1]} 行 · 所选版本第 {hunk[2]} 行{hunk[3]}</span>;
          return <span key={index} data-removed={line.startsWith('-') || undefined}>{line}</span>;
        })}</pre>
          : <div className={opened.before ? styles.reviewCompare : undefined}>
            {opened.before && <Preview content={opened.before} openUrl={openUrl} />}
            <Preview content={opened.content} openUrl={openUrl} />
          </div>}
        {opened.diff && 'message' in opened.diff && <p>{opened.diff.message}</p>}
        <div className={styles.reviewRow}><span>交回位置 · {active.agreement?.destination || item.destination}</span>
          {opened.source && <button type="button" onClick={() => openSource(opened.source!)}>查看原消息</button>}
          {active.runId && <button type="button" onClick={() => work.select(active.runId!, active.resultId)}>查看原运行</button>}
        </div>
      </> : <p role="status">正在读取原件…</p>}
      {opened && adoption?.versionId !== active.id && <FieldForm key={active.id} label="采用此版本" busy={busy} save={fields => save({
        action: 'adopt', itemId: item.id, versionId: active.id, purpose: fields.get('purpose'), basis: fields.get('basis'), exception: fields.get('exception'),
      })}>
        <label>采用用途和范围<input name="purpose" required defaultValue={active.agreement?.destination || item.destination} /></label>
        <label>采用依据<textarea name="basis" required defaultValue={verdict?.evidence} /></label>
        <label>明确接受的例外（如有）<textarea name="exception" /></label>
      </FieldForm>}
      {review.adoptions.some(row => row.itemId === item.id) && <details className={styles.reviewDisclosure}><summary>采纳记录</summary>
        <ul>{review.adoptions.filter(row => row.itemId === item.id).slice().reverse().map(row => <li key={row.id}>
          v{versions.find(version => version.id === row.versionId)?.number || '—'} · {row.purpose} · {row.basis}{row.exception && ' · 例外 ' + row.exception}
        </li>)}</ul>
      </details>}
    </div>}
    {!task.archived && <details className={styles.reviewDisclosure}><summary>交付选项</summary>
      <PublishVersion item={item} task={task} work={work} busy={busy} save={save} /><ItemDefinition item={item} busy={busy} save={save} />
    </details>}
  </li>;
}

function CheckLine({ check, review, task, busy, save }: { check: DeliveryCheck; review: WorkReviewView; task: WorkItem; busy: boolean; save: Save }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [method, setMethod] = useState('human');
  const [verdict, setVerdict] = useState('pass');
  const requested = check.request && !currentDeliveryVerdict(review, check, check.request.versions, workReviewPlanVersion(task), workReviewMaterials(task));
  const selected = check.itemIds.map(id => picked[id] ?? (requested ? check.request?.versions.find(versionId => review.versions.find(row => row.id === versionId)?.itemId === id) : undefined)
    ?? review.versions.filter(row => row.itemId === id).at(-1)?.id ?? '');
  const state = currentDeliveryVerdict(review, check, selected, workReviewPlanVersion(task), workReviewMaterials(task));
  const history = review.verdicts.filter(row => row.checkId === check.id).slice().reverse();
  const status = state ? reviewVerdictLabels[state.verdict] : history.length ? '待复核' : '待判';
  const possible = selected.every(Boolean);
  return <li className={styles.reviewLine}><details className={styles.reviewDisclosure} id={'review-' + check.id}>
    <summary className={styles.checkSummary}><strong>{check.name}</strong><span>{status}</span></summary>
    <div className={display.checkBody}><p>{check.criterion}</p>{check.evidence && <p className={display.metadata}>证据要求 · {check.evidence}</p>}
    {check.itemIds.map((id, index) => <label key={id} className={display.checkVersion}>{review.items.find(row => row.id === id)?.name}版本
      <select value={selected[index]} onChange={event => setPicked(previous => ({ ...previous, [id]: event.target.value }))}>
        <option value="">未选版本</option>{review.versions.filter(row => row.itemId === id).slice().reverse().map(row => <option key={row.id} value={row.id}>v{row.number}</option>)}
      </select>
    </label>)}
    {state && <div className={display.verdict}>
      <p>{state.evidence}</p><p className={display.metadata}>{[state.actor === 'being' ? 'Being' : '本人', state.location, state.method === 'tool' && '工具回执', state.verdict === 'fail' && '等待复验'].filter(Boolean).join(' · ')}</p>
    </div>}</div>
    {state?.verdict === 'pass' && check.itemIds.length > 1 && !task.archived && <FieldForm label="采用这一组版本" busy={busy} save={fields => save({
      action: 'adopt-group', versionIds: selected, purpose: fields.get('purpose'), basis: fields.get('basis'), exception: fields.get('exception'),
    })}>
      <label>采用整组的用途<input name="purpose" required defaultValue={check.name} /></label>
      <label>采用依据<textarea name="basis" required defaultValue={state.evidence} /></label>
      <label>明确接受的例外（如有）<textarea name="exception" /></label>
    </FieldForm>}
    {!task.archived && <>{possible ? <FieldForm label="记录判定或退回" busy={busy} save={fields => save({ action: 'verdict', checkId: check.id, checkVersion: check.version,
      versions: selected, verdict, method, evidence: fields.get('evidence'), location: fields.get('location'), evidenceResultId: fields.get('evidenceResultId') })}>
      <label>判定<select value={verdict} onChange={event => setVerdict(event.target.value)}>
        <option value="pass">通过</option><option value="fail">退回此项</option><option value="unverified">未核实</option>
      </select></label>
      <label>依据类型<select value={method} onChange={event => setMethod(event.target.value)}>
        <option value="human">本人检查</option><option value="tool">实际工具回执</option>
      </select></label>
      {method === 'tool' && <label>原工具回执<select name="evidenceResultId" required>
        <option value="">请选择</option>{task.executions?.map(row => <option key={row.resultId} value={row.resultId}>{new Date(row.at).toLocaleString()} · {row.executor}</option>)}
      </select></label>}
      <label>{verdict === 'fail' ? '问题及需要修改的范围' : '检查范围、证据或报错'}<textarea name="evidence" required /></label>
      <label>原件位置<input key={selected.join(',')} name="location" defaultValue={state?.location} placeholder="例如 第三段 / 文件第 8 行" /></label>
    </FieldForm> : <p>请先选齐已交回的成果版本。</p>}
    {possible && !state && history.some(row => row.verdict === 'pass') && <FieldForm label="核对后沿用原通过判定" busy={busy}
      save={fields => save({ action: 'carry', checkId: check.id, checkVersion: check.version, versions: selected, from: fields.get('from'), evidence: fields.get('evidence') })}>
      <label>原判定<select name="from">{history.filter(row => row.verdict === 'pass').map(row => <option key={row.id} value={row.id}>{row.evidence}</option>)}</select></label>
      <label>实际比对依据<textarea name="evidence" required /></label>
    </FieldForm>}
    <CheckDefinition check={check} items={review.items.filter(row => !row.retired)} busy={busy} save={save} /></>}
    {!!history.length && <details><summary>原判定与退回记录</summary><ul>{history.map(row => <li key={row.id}>
      条件 v{row.checkVersion} · {reviewVerdictLabels[row.verdict]} · {row.evidence}{row.location && ' · ' + row.location}
    </li>)}</ul></details>}
    {!!check.history?.length && <details><summary>原检查口径</summary><ul>{check.history.map(row => <li key={row.version}>
      v{row.version} · {row.name} · {row.criterion} · {row.evidence}
    </li>)}</ul></details>}
  </details></li>;
}

function BatchChecks({ review, busy, save }: { review: WorkReviewView; busy: boolean; save: Save }) {
  const known = useRef(new Map<string, string>());
  const checks = review.checks.filter(check => check.itemIds.every(id => review.versions.some(row => row.itemId === id)));
  if (checks.length < 2) return null;
  return <FieldForm label="批量记录已检查项" busy={busy} save={fields => {
    const selected = fields.getAll('selected');
    const entries = checks.filter(check => selected.includes(check.id)).map(check => {
      const entry = { checkId: check.id, checkVersion: check.version, versions: check.itemIds.map(id => fields.get(check.id + ':' + id)),
        verdict: fields.get(check.id + ':verdict'), evidence: fields.get(check.id + ':evidence'), location: fields.get(check.id + ':location') };
      const fingerprint = JSON.stringify(entry);
      const requestId = known.current.get(fingerprint) || crypto.randomUUID();
      known.current.set(fingerprint, requestId);
      return { ...entry, requestId };
    });
    return save({ action: 'batch-verdicts', entries });
  }}>{checks.map(check => <details key={check.id} className={styles.reviewDisclosure}><summary>{check.name}</summary>
    <label><input name="selected" type="checkbox" value={check.id} /> 提交此项的实际判定</label>
    {check.itemIds.map(id => <label key={id}>{review.items.find(row => row.id === id)?.name}版本 <select name={check.id + ':' + id}>
      <option value="">未选版本</option>{review.versions.filter(row => row.itemId === id).map(row => <option key={row.id} value={row.id}>v{row.number}</option>)}
    </select></label>)}
    <label>实际判定<select name={check.id + ':verdict'}><option value="">请选择</option><option value="pass">通过</option>
      <option value="fail">退回</option><option value="unverified">未核实</option></select></label>
    <label>检查依据<textarea name={check.id + ':evidence'} /></label>
    <label>原件位置<input name={check.id + ':location'} /></label>
  </details>)}</FieldForm>;
}

export function WorkDeliveryReview({ task, work, requested, openUrl, openSource, openCheck, openVersion }: {
  task: WorkItem; work: WorkModel; requested: boolean; openUrl: (url: string) => void; openSource: (source: WorkChatSource) => void; openCheck?: string; openVersion?: string;
}) {
  const [review, setReview] = useState<WorkReviewView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<{ value: string; id: string } | undefined>(undefined);
  const endpoint = work.endpoint;
  const resource = `items/${task.id}/delivery`;
  useEffect(() => {
    let current = true;
    const read = () => void work.workRequest<WorkReviewView>(resource).then(value => { if (current && endpoint === work.endpoint) setReview(value); },
      (error: Error) => { if (current) setError(error.message); });
    read();
    window.addEventListener('beings:work-changed', read);
    return () => { current = false; window.removeEventListener('beings:work-changed', read); };
  }, [endpoint, resource, work]);
  useEffect(() => {
    if (!openCheck) return;
    const field = document.getElementById('review-' + openCheck) as HTMLDetailsElement | null;
    if (field) { field.open = true; field.querySelector('summary')?.focus(); }
  }, [!!review, openCheck]);
  if (!requested && !review?.items.length && !error && !openVersion) return null;
  const save: Save = async input => {
    const value = JSON.stringify(input);
    if (request.current?.value !== value) request.current = { value, id: crypto.randomUUID() };
    setBusy(true); setError('');
    try {
      const response = await work.workRequest<WorkReviewView | { review: WorkReviewView; entries: { ok: boolean; error?: string }[] }>(resource, 'POST', { ...input, requestId: request.current.id,
        expectedRevision: review?.revision || 0, planVersion: workReviewPlanVersion(task), materials: workReviewMaterials(task) });
      if (endpoint !== work.endpoint) return false;
      request.current = undefined; setReview('review' in response ? response.review : response);
      void work.refresh();
      if ('review' in response) {
        const failures = response.entries.filter(row => !row.ok);
        if (failures.length) {
          setError(`${response.entries.length - failures.length} 项已保存。其余项：${failures.map(row => row.error).join('、')}`);
          return false;
        }
      }
      return true;
    } catch (error) {
      setError((error as Error).message);
      const latest = await work.workRequest<WorkReviewView>(resource).catch(() => undefined);
      if (latest && endpoint === work.endpoint) setReview(latest);
      return false;
    } finally { setBusy(false); }
  };
  const exact = openVersion && review?.versions.find(row => row.id === openVersion);
  const items = review?.items.filter(row => !row.retired || exact && row.id === exact.itemId) || [];
  const missing = items.filter(row => row.required && !review?.versions.some(version => version.itemId === row.id && !version.staged));
  const someDelivered = review?.versions.some(row => !row.staged);
  return <section className={styles.itemPlan} aria-label="成果与审阅">
    <header><h3 className={styles.detailSectionTitle}>成果</h3>
      {missing.length > 0 && <span>{someDelivered ? '部分交付' : '未交齐'} · 缺 {missing.map(row => row.name).join('、')}</span>}</header>
    {error && <p role="alert">{error}</p>}
    {!!openVersion && review && !exact && <p role="alert">找不到指定的成果版本。</p>}
    {!!items.length && review && <ul className={styles.reviewList}>{items.map(row => <DeliveryLine key={row.id} item={row} review={review}
      task={task} work={work} busy={busy} save={save} openUrl={openUrl} openSource={openSource} openVersion={exact && exact.itemId === row.id ? exact.id : undefined} />)}</ul>}

    {review && !!items.length && <details className={styles.reviewDisclosure} open={openCheck ? true : undefined}>
      <summary>分项审阅{review.checks.length ? ' · ' + review.checks.length + ' 项' : ' · 待定口径'}</summary>
      <ul className={styles.reviewList}>{review.checks.map(row => <CheckLine key={row.id} check={row} review={review} task={task} busy={busy} save={save} />)}</ul>
      {!task.archived && <CheckDefinition items={items} busy={busy} save={save} />}
      {!task.archived && <BatchChecks review={review} busy={busy} save={save} />}
    </details>}
    {!task.archived && <ItemDefinition busy={busy} save={save} />}
    {review?.items.length && !task.archived && workLifecycle(task) === 'open' ? <FieldForm label="确认整件任务完成" busy={busy} save={async fields => {
      setError(''); setBusy(true);
      try {
        await work.workRequest(`items/${task.id}/management`, 'PATCH', { action: 'complete', expectedLifecycle: 'open', reviewRevision: review.revision,
          judgement: { version: workReviewPlanVersion(task), basis: fields.get('basis'), exception: fields.get('exception') || undefined } });
        await work.refresh();
        return true;
      } catch (error) { setError((error as Error).message); return false; }
      finally { setBusy(false); }
    }}>
      <label>整件工作已完成的依据<textarea name="basis" required /></label>
      <label>明确接受的例外（如有）<textarea name="exception" /></label>
    </FieldForm> : null}
  </section>;
}
