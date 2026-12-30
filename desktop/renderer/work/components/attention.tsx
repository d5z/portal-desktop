import { attentionGoals } from '../models/goal-view';
import { workFileTarget } from '../../shared/components/work-artifact-file';
import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DesktopAPI } from '../../../shared/types';
import {
  workAcceptanceNotice,
  workNeedsAttention,
  workStages,
  type WorkAttentionEntry,
} from '../../../shared/work/domain';
import { localFileReference } from '../../../shared/files/local';
import { FileTypeIcon } from '../../shared/components/file-type-icon';
import { EmptyResults } from '../../shared/components/empty-results';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkInputForm } from '../../shared/components/work-input-form';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { WorkIcon } from '../../shared/icons/work-icon';
import { LocalFileAction, LocalFileLink } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { deliveryText, useDeliverySummary } from '../hooks/use-delivery-summary';
import base from '../work.module.scss';
import type { WorkModel } from '../models/work';
import { WorkButton } from './controls';
import styles from './attention.module.scss';

const filters = localized(
  () =>
    ({
      all: { label: commonText('all'), prompt: t('attentionDraft') },
      questions: { label: t('awaitingReply'), prompt: t('questionsDraft') },
      review: { label: t('inReview'), prompt: t('reviewDraft') },
      check: { label: t('needsVerification'), prompt: t('verifyPendingTasks') },
      blocked: { label: t('blocked'), prompt: t('blockedDraft') },
      deferred: { label: commonText('deferred'), prompt: t('deferredDraft') },
    }) satisfies Record<WorkModel['attentionStage'], { label: string; prompt: string }>,
);

const queueStages = ['all', 'questions', 'review', 'blocked', 'check', 'deferred'] as const;

const signals = localized(
  () =>
    ({
      questions: { icon: 'question', label: t('awaitingReply') },
      review: { icon: 'file', label: t('inReview') },
      check: { icon: 'search', label: t('needsVerification') },
      blocked: { icon: 'error', label: t('blocked') },
      deferred: { icon: 'pause', label: commonText('deferred') },
    }) as const,
);
type AttentionKind = keyof ReturnType<typeof signals>;

function attentionKinds(item: WorkAttentionEntry): AttentionKind[] {
  const kinds: AttentionKind[] = [];
  if (item.inputRequest || item.questions?.some((question) => question.status === 'open'))
    kinds.push('questions');
  if (item.stage === 'review' && !item.reviewing) kinds.push('review');
  if (item.check) kinds.push('check');
  if (!item.inputRequest && (item.stage === 'blocked' || item.reason !== undefined))
    kinds.push('blocked');
  if (item.questions?.some((question) => question.status === 'deferred')) kinds.push('deferred');
  return kinds;
}

export function useWorkAttention(work: WorkModel, api: DesktopAPI) {
  const endpoint = work.endpoint;
  const [state, setState] = useState<{
    endpoint: string;
    entries?: WorkAttentionEntry[];
    error?: string;
  }>();
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const revision = useRef(0);
  const reload = useCallback(async () => {
    if (!endpoint || work.endpoint !== endpoint) return;
    const request = ++revision.current;
    try {
      const entries = await work.workRequest<WorkAttentionEntry[]>('attention');
      if (request === revision.current)
        setState((previous) => {
          if (previous?.endpoint !== endpoint || !previous.entries) return { endpoint, entries };
          const incoming = new Map(entries.map((item) => [item.id, item]));
          const retained = previous.entries.flatMap(({ id }) => {
            const item = incoming.get(id);
            incoming.delete(id);
            return item ? [item] : [];
          });
          return { endpoint, entries: [...retained, ...incoming.values()] };
        });
    } catch (failure) {
      if (request === revision.current)
        setState((previous) => ({
          endpoint,
          entries: previous?.endpoint === endpoint ? previous.entries : undefined,
          error: (failure as Error).message,
        }));
    }
  }, [endpoint, work]);
  useEffect(() => {
    const readConnectivity = () => {
      setOffline(!navigator.onLine);
      if (navigator.onLine) void reload();
    };
    window.addEventListener('online', readConnectivity);
    window.addEventListener('offline', readConnectivity);
    const unsubscribe = api.onWorkChanged?.((changed) => {
      if (changed === endpoint) void reload();
    });
    void reload();
    return () => {
      revision.current += 1;
      unsubscribe?.();
      window.removeEventListener('online', readConnectivity);
      window.removeEventListener('offline', readConnectivity);
    };
  }, [api, endpoint, reload]);

  const entries = state?.endpoint === endpoint ? state.entries : undefined;
  const active = entries?.filter((item) => workNeedsAttention(item));
  const groups = entries &&
    active && {
      all: active,
      questions: active.filter((item) => attentionKinds(item).includes('questions')),
      review: active.filter((item) => item.stage === 'review' && !item.reviewing),
      check: active.filter((item) => item.check),
      blocked: active.filter((item) => attentionKinds(item).includes('blocked')),
      deferred: entries.filter((item) => item.questions?.some((q) => q.status === 'deferred')),
    };
  return { groups, offline, reload, error: state?.endpoint === endpoint ? state.error : undefined };
}

export function WorkAttention({
  work,
  queue,
  discuss,
  discussItem,
  host,
}: {
  host: HTMLDivElement | null;
  work: WorkModel;
  queue: ReturnType<typeof useWorkAttention>;
  discuss: (prompt: string) => void;
  discussItem: (item: WorkAttentionEntry, kind: 'review' | 'blocked') => void;
}) {
  const { groups, offline, error, reload } = queue;
  const stage = work.attentionStage;
  const visible = groups?.[stage];
  const panel = useRef<HTMLElement>(null);
  const restored = useRef(false);
  const [selection, setSelection] = useState({ id: '', index: 0 });
  const advance = useRef<{
    id: string;
    index: number;
    questionId: string;
    status: 'open' | 'deferred';
    stage: typeof stage;
  } | null>(null);
  const current =
    visible?.find((row) => row.id === selection.id) ??
    visible?.[Math.min(selection.index, visible.length - 1)];
  const kinds = current ? attentionKinds(current) : [];
  const checkLabel =
    current?.stage === 'delivery_failed' ? workStages.delivery_failed : t('needsVerification');
  const task = current && work.snapshot?.items?.find((item) => item.id === current.id);
  const linkedGoals = task && attentionGoals(work.snapshot?.items ?? [], work.projects)(task);
  const prerequisite =
    current?.check?.prerequisiteId &&
    work.snapshot?.items?.find((row) => row.id === current.check?.prerequisiteId);
  const goals = linkedGoals && work.goals.filter((goal) => linkedGoals.has(goal.id));
  const resultId = kinds.includes('review') ? current?.latestResultId : undefined;
  const impact =
    resultId && current && workAcceptanceNotice(current.id, work.snapshot?.items ?? []);
  const { result, summary, notice } = useDeliverySummary(work, resultId);
  const files = task?.executions?.find((run) => run.resultId === resultId)?.files ?? result?.files;
  const body = deliveryText(summary, files, 'body');
  const filePath =
    !files?.length && body && /^(?:[\\/]|[a-z]:[\\/]|~\/|file:)/i.test(body)
      ? localFileReference(body)
      : undefined;
  const content = body && (
    <LocalFileAction.Provider value={undefined}>
      <ChatMessageMarkdown className={base.resultBody} content={body} />
    </LocalFileAction.Provider>
  );
  const runId = task?.runIds.findLast((id) => work.threads.some((thread) => thread.id === id));

  const changeStage = (value: typeof stage) => {
    work.attentionStage = value;
    setSelection({ id: '', index: 0 });
    work.changed();
  };

  useLayoutEffect(() => {
    if (restored.current || !visible) return;
    restored.current = true;
    const position =
      work.viewScroll.get(work.viewKey + ':attention-list') ||
      work.viewScroll.get(work.viewKey + ':page');
    if (position)
      panel.current
        ?.querySelector('[data-work-scroll="attention-list"]')
        ?.scrollTo(position.left, position.top);
    if (work.attentionReturnItem) {
      const id = work.attentionReturnItem;
      const index = visible.findIndex((item) => item.id === id);
      if (index >= 0) setSelection({ id, index });
      const row = panel.current?.querySelector<HTMLButtonElement>(
        '[data-work-item="' + CSS.escape(id) + '"]',
      );
      (
        row ||
        panel.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')
      )?.focus({ preventScroll: true });
      work.attentionReturnItem = '';
    }
  }, [visible, work]);

  useLayoutEffect(() => {
    const next = advance.current;
    if (!next || !visible) return;
    if (next.stage !== stage) {
      advance.current = null;
      return;
    }
    const previous = visible.find((row) => row.id === next.id);
    if (
      previous?.inputRequest?.id === next.questionId ||
      previous?.questions?.some(
        (question) => question.id === next.questionId && question.status === next.status,
      )
    )
      return;
    advance.current = null;
    if (selection.id && selection.id !== next.id) return;
    const activeElement = document.activeElement;
    const detail = panel.current?.querySelector('[data-attention-detail]');
    if (activeElement !== document.body && !detail?.contains(activeElement)) return;
    const nextItem = previous ?? visible[Math.min(next.index, visible.length - 1)];
    setSelection(
      nextItem ? { id: nextItem.id, index: visible.indexOf(nextItem) } : { id: '', index: 0 },
    );
    const row =
      nextItem &&
      panel.current?.querySelector<HTMLButtonElement>(
        '[data-work-item="' + CSS.escape(nextItem.id) + '"]',
      );
    const nextQuestions =
      previous &&
      detail?.querySelector(
        '[data-inline-questions="' + (next.status === 'deferred' ? 'open' : next.status) + '"]',
      );
    const nextQuestion =
      nextQuestions &&
      (nextQuestions.querySelector<HTMLElement>(':is(input, textarea):enabled:not([readonly])') ??
        nextQuestions.querySelector<HTMLElement>('button:enabled'));
    const nextAction =
      previous && detail?.querySelector<HTMLElement>('[data-attention-action]:enabled');
    (
      nextQuestion ||
      nextAction ||
      row ||
      panel.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')
    )?.focus();
  }, [visible, stage, selection.id]);

  function renderQuestions(item: WorkAttentionEntry, status: 'open' | 'deferred') {
    const questions = item.questions?.filter((question) => question.status === status);
    const input = status === 'open' ? item.inputRequest : undefined;
    if (!questions?.length && !input) return null;
    const title = status === 'open' ? t('awaitingReply') : commonText('deferred');
    function afterReply(questionId: string) {
      advance.current = {
        id: item.id,
        index: visible?.indexOf(item) ?? 0,
        questionId,
        status,
        stage,
      };
      return reload();
    }
    return (
      <section className={styles.section} aria-label={title}>
        {!input && <h3>{title}</h3>}
        <div className={styles.questions} data-inline-questions={status}>
          {input && (
            <WorkInputForm
              key={input.id}
              request={input}
              {...work.choiceProps(item.id, input.id)}
              drafts={work.items.answerDrafts}
              readOnly={offline}
              submit={async (answers) => {
                await work.answerInput(input, answers, reload);
                await afterReply(input.id);
              }}
            />
          )}
          {questions?.map((question) => (
            <WorkQuestionCard
              key={question.id}
              question={question}
              {...work.choiceProps(item.id, question.id)}
              drafts={work.items.answerDrafts}
              inline
              readOnly={offline}
              submit={async (action, answer) => {
                await work.answerQuestion(item.id, question.id, action, answer);
                await afterReply(question.id);
              }}
            />
          ))}
        </div>
      </section>
    );
  }

  const sections = current && {
    questions: renderQuestions(current, 'open'),
    deferred: renderQuestions(current, 'deferred'),
    review: (
      <section className={styles.section} aria-label={t('inReview')}>
        <h3>
          {t('inReview')}
          {current.deliveryVersion && (
            <small>{t('deliveryVersion', { deliveryVersion: current.deliveryVersion })}</small>
          )}
        </h3>
        {!!files?.length && (
          <ul className={styles.files} aria-label={commonText('deliveredFiles')}>
            {files.map((file) => (
              <li key={file.source || file.path}>
                <LocalFileLink {...workFileTarget(file)} listCard={{ name: file.name }} />
              </li>
            ))}
          </ul>
        )}
        {impact && <p>{impact}</p>}
        {notice && <p role="status">{notice}</p>}
        {filePath ? (
          <details className={styles.file}>
            <summary>
              <FileTypeIcon path={filePath} compact />
              <span>{filePath.split(/[\\/]/).at(-1)}</span>
              <WorkIcon name="chevron-right" width={14} />
            </summary>
            <p>{body}</p>
          </details>
        ) : files?.length && content ? (
          <details key={resultId} className={base.deliverySummary}>
            <summary className={base.detailDisclosure}>
              <WorkIcon name="file" width="14" height="14" />
              <span>{t('fullResult')}</span>
              <WorkIcon name="chevron-right" width="14" height="14" />
            </summary>
            {content}
          </details>
        ) : (
          content
        )}
        <div className={styles.actions}>
          {current.latestResultId && (
            <WorkButton
              variant="primary"
              data-attention-action
              onClick={() => work.openDelivery(current.id, current.latestResultId!)}
            >
              {t('viewDelivery')}
            </WorkButton>
          )}
          <WorkButton
            variant="secondary"
            icon="conversation"
            data-attention-action
            disabled={offline}
            onClick={() => discussItem(current, 'review')}
          >
            {t('askBeingToVerify')}
          </WorkButton>
        </div>
      </section>
    ),
    check: current.check && (
      <section className={styles.section} aria-label={checkLabel}>
        <h3>{checkLabel}</h3>
        <p>{current.check.reason}</p>
        {prerequisite && (
          <div className={styles.actions}>
            <WorkButton onClick={() => work.select(prerequisite.id)}>
              {t('viewPrerequisiteTitle', { title: prerequisite.title })}
            </WorkButton>
          </div>
        )}
      </section>
    ),
    blocked: (
      <section className={styles.section} aria-label={t('blocked')}>
        <h3>{t('blocked')}</h3>
        {current.reason && <p>{current.reason}</p>}
        <div className={styles.actions}>
          {current.reason !== undefined && (
            <WorkButton
              variant="primary"
              data-attention-action
              disabled={offline}
              onClick={() => {
                work.blockerItemId = current.id;
                work.changed();
              }}
            >
              {t('resolveBlocker')}
            </WorkButton>
          )}
          <WorkButton
            variant="secondary"
            icon="conversation"
            data-attention-action
            disabled={offline}
            onClick={() => discussItem(current, 'blocked')}
          >
            {t('askBeingToInvestigate')}
          </WorkButton>
        </div>
      </section>
    ),
  };
  const sectionOrder = stage === 'all' ? kinds : [stage, ...kinds.filter((kind) => kind !== stage)];

  return (
    <section ref={panel} className={styles.queue} aria-label={t('tasksThatNeedMyAttention')}>
      {host &&
        !!visible?.length &&
        !error &&
        !offline &&
        createPortal(
          <WorkButton icon="conversation" compact onClick={() => discuss(filters()[stage].prompt)}>
            {t('reviewWithBeing')}
          </WorkButton>,
          host,
        )}
      <div className={styles.layout}>
        <div className={styles.left}>
          <SegmentedTabs
            choice
            className={styles.filters}
            label={t('filterTasksNeedingAttention')}
            value={stage}
            options={queueStages
              .filter((value) => value !== 'check' || stage === 'check' || groups?.check.length)
              .map((value) => ({ value, label: filters()[value].label }))}
            onChange={changeStage}
          />
          {offline ? (
            <p className={styles.state} role="status">
              {visible?.length ? t('offlineCached') : t('offlineAttention')}
            </p>
          ) : error ? (
            <div className={styles.state} role="alert">
              <span title={error}>{t('attentionLoadFailed')}</span>
              <WorkButton compact onClick={() => void reload()}>
                {commonText('retry')}
              </WorkButton>
            </div>
          ) : !visible ? (
            <p className={styles.state} role="status">
              {t('attentionLoading')}
            </p>
          ) : !visible.length ? (
            <div className={styles.empty}>
              <EmptyResults
                icon={<WorkIcon name={stage === 'all' ? 'check' : signals()[stage].icon} />}
                title={
                  stage === 'all'
                    ? t('nothingNeedsYourAttention')
                    : t('noTasksInFilter', { label: filters()[stage].label })
                }
                action={
                  stage !== 'all' && groups?.all.length
                    ? {
                        label: t('showAllPending'),
                        onClick: () => {
                          changeStage('all');
                          panel.current
                            ?.querySelector<HTMLButtonElement>('[role="radio"]')
                            ?.focus();
                        },
                      }
                    : undefined
                }
              />
            </div>
          ) : null}
          {!!visible?.length && (
            <ul className={styles.list} role="list" data-work-scroll="attention-list">
              {visible.map((item, index) => {
                const summary =
                  item.inputRequest?.questions[0]?.prompt ||
                  item.reason ||
                  item.check?.reason ||
                  item.questions?.find(
                    (question) => question.status === (stage === 'deferred' ? 'deferred' : 'open'),
                  )?.prompt;
                return (
                  <li key={item.id} data-attention-row={item.id}>
                    <button
                      type="button"
                      className={styles.entry}
                      data-work-item={item.id}
                      aria-current={current?.id === item.id || undefined}
                      onClick={() => setSelection({ id: item.id, index })}
                    >
                      <strong title={item.title}>{item.title}</strong>
                      <small className={styles.metadata}>
                        {attentionKinds(item).map((kind) => (
                          <span className={styles.signal} data-kind={kind} key={kind}>
                            <WorkIcon name={signals()[kind].icon} width="12" height="12" />
                            {kind === 'check' && item.stage === 'delivery_failed'
                              ? workStages.delivery_failed
                              : signals()[kind].label}
                          </span>
                        ))}
                        {item.project && (
                          <span className={styles.project} title={item.project}>
                            {item.project}
                          </span>
                        )}
                      </small>
                      {summary && (
                        <span className={styles.summary} title={summary}>
                          {summary}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {current && (
          <section
            key={current.id}
            className={styles.detail}
            aria-label={t('taskDetails')}
            data-attention-detail
            data-work-scroll="attention-detail"
          >
            <div className={styles.detailInner}>
              <header className={styles.detailHeading}>
                <h2>{current.title}</h2>
                <div className={styles.actions}>
                  {goals?.map((goal) => (
                    <WorkButton
                      key={goal.id}
                      icon="goal"
                      compact
                      onClick={() => work.openGoals(goal.id)}
                    >
                      {goal.title}
                    </WorkButton>
                  ))}

                  <WorkButton
                    icon="open"
                    variant="secondary"
                    compact
                    onClick={() => work.select(current.id)}
                  >
                    {current.id.startsWith('work_') ? t('openTask') : t('openRunHistory')}
                  </WorkButton>
                  {runId && (
                    <WorkButton icon="session" compact onClick={() => work.select(runId)}>
                      {t('viewRun')}
                    </WorkButton>
                  )}
                </div>
              </header>
              {sectionOrder.map((kind) => (
                <Fragment key={kind}>{sections?.[kind]}</Fragment>
              ))}
            </div>
          </section>
        )}
      </div>
    </section>
  );
}
