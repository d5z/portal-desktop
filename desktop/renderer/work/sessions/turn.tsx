import { useLocale } from '../../shared/hooks/use-locale';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { memo, useCallback, type ReactNode } from 'react';
import {
  isActiveTaskStatus,
  type SceneTask,
  type SubagentStep,
} from '../../../shared/subagent/tasks';
import { cleanContent } from '../../shared/lib/clean-content';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { ChatActivity } from '../../shared/components/chat-activity';
import type { ActivityEntry, Run } from '../../shared/models/chat-activity';
import { timeoutProgress, workStatus } from '../../../shared/work/view';
import type { WorkDeliveryFile } from '../../../shared/work/domain';
import { PartialFiles } from '../components/partial-files';
import { withoutWorkReceiptInstructions, workReceiptMarker } from '../../../shared/work/prompts';
import { WorkAttachmentTile } from './attachment';
import styles from '../work.module.scss';

export const WorkTurn = memo(
  function WorkTurn({
    task,
    steps,
    timeoutSummary,
    timeoutFiles,
    request,
    detail,
    endpoint,
    onPlace,
  }: {
    task: SceneTask;
    steps: SubagentStep[];
    timeoutSummary?: string;
    timeoutFiles?: WorkDeliveryFile[];
    request?: string;
    detail: boolean;
    endpoint: string;
    onPlace: (target: PlaceTarget) => void;
  }) {
    useLocale();

    const outcomes = new Map(
      steps.filter((step) => step.kind === 'tool-result').map((step) => [step.callId, step]),
    );
    const lastToolIndex = steps.map((step) => step.kind).lastIndexOf('tool');
    const codex = task.executor === 'codex';
    const firstUserIndex = codex ? steps.findIndex((step) => step.kind === 'started') : -1;
    const active = isActiveTaskStatus(task.status);
    const statusUnknown = task.status === 'unknown';
    const renderLocalImage = useCallback(
      (reference: string, alt: string) => {
        const path =
          task.workdir && !/^(?:[\\/]|[a-z]:[\\/]|~\/)/i.test(reference)
            ? `${task.workdir.replace(/[\\/]$/, '')}/${reference}`
            : reference;
        return (
          <WorkAttachmentTile
            source={{ type: 'localImage', path, name: alt || reference.split(/[\\/]/).pop()! }}
            endpoint={endpoint}
            inline
          />
        );
      },
      [task.workdir, endpoint],
    );
    const userMessage = (
      text?: string,
      attachments: NonNullable<SubagentStep['attachments']> = [],
      key?: string | number,
    ) => (
      <div key={key} className={styles.userMessage} aria-label={t('yourMessage')}>
        {attachments.length > 0 && (
          <div
            className={styles.historyAttachments}
            role="group"
            aria-label={t('messageAttachments')}
          >
            {attachments.map((source, index) => (
              <WorkAttachmentTile
                key={index}
                source={source}
                endpoint={endpoint}
                executor={task.executor}
                sessionId={task.nativeId}
              />
            ))}
          </div>
        )}
        {text && (
          <ChatMessageMarkdown
            sent
            inlineFileLinks
            content={withoutWorkReceiptInstructions(text)}
            className={styles.bubble}
            onPlace={onPlace}
          />
        )}
      </div>
    );
    const hasLegacyReceipt = (text?: string) =>
      !!text && withoutWorkReceiptInstructions(text) !== text;
    const legacyReceipt =
      hasLegacyReceipt(task.userMessage || task.brief) ||
      steps.some((step) => step.kind === 'started' && hasLegacyReceipt(step.input));
    const messageText = (step: SubagentStep) => {
      const text = cleanContent(step.output || '');
      return legacyReceipt && step.kind === 'message'
        ? text.replace(workReceiptMarker, '').trimEnd()
        : text;
    };
    const isProgressText = (step: SubagentStep, index: number) =>
      !codex && step.kind === 'message' && (active || index < lastToolIndex);
    let lastTrace = -1;
    let pendingTool: ActivityEntry | undefined;
    const trace = steps.map((step, index): ActivityEntry | undefined => {
      if (step.kind === 'thinking' || isProgressText(step, index)) {
        const text = messageText(step);
        if (!text) return undefined;
        lastTrace = index;
        return { type: step.kind === 'thinking' ? 'think' : 'progress', id: step.itemId, text };
      }
      if (step.kind !== 'tool') return undefined;
      const outcome = outcomes.get(step.callId);
      const entry = {
        type: 'tool',
        toolCallId: step.callId,
        name: step.name,
        arg: step.input?.split('\n')[0],
        inputDetail: step.input,
        resultDetail: outcome?.output,
        done: !!outcome,
        error: outcome?.failed,
      };
      lastTrace = index;
      if (task.status === 'running' && !outcome) pendingTool = entry;
      return entry;
    });
    const status: Run['status'] = statusUnknown
      ? 'waiting'
      : pendingTool
        ? 'working'
        : task.status === 'running'
          ? 'thinking'
          : task.status === 'queued'
            ? 'queued'
            : task.status === 'done'
              ? 'done'
              : task.status === 'cancelled' || task.status === 'interrupted'
                ? 'stopped'
                : 'error';
    const activity = (
      entries: ActivityEntry[],
      key: string | number,
      settledBlock = false,
      showDuration = true,
    ) => (
      <ChatActivity
        key={`activity-${key}`}
        showDuration={showDuration}
        run={{
          kind: 'run',
          id: task.id,
          start: task.createdAt,
          end:
            settledBlock || (!active && !statusUnknown)
              ? task.endedAt || steps.at(-1)?.at || task.createdAt
              : undefined,
          label: pendingTool
            ? t('runningValue', {
                value: pendingTool.arg || pendingTool.name || commonText('tool'),
              })
            : task.status === 'running'
              ? t('thinking')
              : workStatus[task.status],
          hint: '',
          arg: '',
          waitingForReply: !settledBlock && statusUnknown,
          status: settledBlock ? 'done' : status,
          outcome:
            !settledBlock && (status === 'error' || status === 'stopped') ? status : undefined,
          entries,
        }}
      />
    );
    const messages: ReactNode[] = [];
    if (codex) {
      // The native item order can contain commentary and further user messages within one turn.
      // Keep each process block at its position, and only use live status for the trailing block.
      let entries: ActivityEntry[] = [];
      let precedingMessage: string | number = 'start';
      let lastMessage: SubagentStep | undefined;
      for (const [index, step] of steps.entries()) {
        if (index === firstUserIndex) continue;
        const entry = trace[index];
        if (entry) {
          entries.push(entry);
          continue;
        }
        const reply = step.kind === 'message' ? messageText(step) : '';
        if (!reply && step.kind !== 'started') continue;
        if (entries.length) {
          messages.push(
            activity(entries, precedingMessage, true, task.status === 'done' && index > lastTrace),
          );
          entries = [];
        }
        lastMessage = step;
        precedingMessage = step.itemId ?? index;
        messages.push(
          step.kind === 'started' ? (
            userMessage(step.input, step.attachments, precedingMessage)
          ) : (
            <div
              key={precedingMessage}
              className={styles.assistantMessage}
              aria-label={t('subagentMessage')}
            >
              <ChatMessageMarkdown
                content={reply}
                className={styles.bubble}
                onPlace={onPlace}
                renderLocalImage={renderLocalImage}
              />
            </div>
          ),
        );
      }
      if (
        entries.length ||
        ((active || statusUnknown) && lastMessage?.phase !== 'final_answer') ||
        (!active && !statusUnknown && (task.status !== 'done' || lastTrace < 0))
      ) {
        messages.push(activity(entries, precedingMessage));
      }
    } else {
      messages.push(
        activity(
          trace.filter((entry) => entry !== undefined),
          0,
        ),
      );
      steps.forEach((step, index) => {
        if (step.kind !== 'message' || isProgressText(step, index)) return;
        const reply = messageText(step);
        if (reply)
          messages.push(
            <ChatMessageMarkdown
              key={index}
              content={reply}
              className={styles.bubble}
              onPlace={onPlace}
              renderLocalImage={renderLocalImage}
            />,
          );
      });
    }
    const notice =
      task.status === 'timeout' ? (
        <>
          <p className={styles.timeoutSummary} role="status">
            {timeoutSummary ||
              [task.error, timeoutProgress(steps, task.resultPreview)].filter(Boolean).join('\n')}
          </p>
          <PartialFiles files={timeoutFiles} />
        </>
      ) : (
        <>
          {task.error && (
            <p className={styles.error} role="alert">
              {task.error}
            </p>
          )}
          {!active && !statusUnknown && task.status !== 'done' && !task.error && (
            <p className={styles.hint}>{workStatus[task.status]}</p>
          )}
          {detail &&
            !active &&
            !statusUnknown &&
            !task.error &&
            !steps.some((step) => step.kind === 'message') && (
              <p className={styles.hint}>{t('noReplyHint')}</p>
            )}
        </>
      );
    return (
      <LocalFileDirectory.Provider value={task.workdir}>
        <article
          className={styles.turn}
          aria-label={t('conversationTurn')}
          data-turn-id={task.id}
          tabIndex={-1}
        >
          {userMessage(
            request,
            codex
              ? steps[firstUserIndex]?.attachments
              : steps.flatMap((step) => step.attachments || []),
          )}
          <div
            className={codex ? styles.codexHistory : styles.assistantMessage}
            aria-label={codex ? undefined : t('subagentMessage')}
          >
            {messages}
            {notice}
          </div>
        </article>
      </LocalFileDirectory.Provider>
    );
  },
  (previous, next) =>
    previous.steps === next.steps &&
    previous.timeoutSummary === next.timeoutSummary &&
    previous.timeoutFiles === next.timeoutFiles &&
    previous.request === next.request &&
    previous.detail === next.detail &&
    previous.endpoint === next.endpoint &&
    previous.onPlace === next.onPlace &&
    JSON.stringify(previous.task) === JSON.stringify(next.task),
);
