import { marked } from 'marked';
import { IntelligentAnswer } from '../../shared/intelligent-ui/answer';
import type { UIActions } from '../../shared/intelligent-ui/view';
import { Fragment, type ComponentProps } from 'react';
import { splitSchedulingHint } from '../models/scheduling';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { readWorkPlan, WorkPlan, WorkPlanLoading } from '../../shared/components/work-plan';
import { WorkConfirmation } from '../../shared/components/work-split';
import {
  submittedWorkSplits,
  type SubmittedWorkSplit,
  type WorkSceneProgress,
} from '../../../shared/work/split';
import { CommandMessageMarkdown } from './command-message';

export function ScheduledMessage({
  text,
  streaming,
  onPlace,
  intelligentUI = false,
  commandLabels = false,
  feedbackCommand,
  storageKey,
  onContinue,
  onSnapshot,
  onEdit,
  messageId,
  workScope,
  sendWorkPlan,
  workPlanReadOnlyMessage,
  planReceipts,
  planDrafts,
  planProgress,
  subagentModels,
}: UIActions & {
  planProgress?: WorkSceneProgress;
  subagentModels?: WorkSceneProgress['subagentModels'];
  planReceipts?: SubmittedWorkSplit[];
  planDrafts?: ComponentProps<typeof WorkPlan>['drafts'];
  sendWorkPlan?: (text: string) => Promise<void>;
  workPlanReadOnlyMessage?: string;
  workScope?: () => string;
  text: string;
  streaming: boolean;
  messageId?: string;
  intelligentUI?: boolean;
  commandLabels?: boolean;
  feedbackCommand?: boolean;
  onPlace?: ComponentProps<typeof ChatMessageMarkdown>['onPlace'];
}) {
  const content = splitSchedulingHint(text);
  if (intelligentUI && content.text.includes('```work-plan')) {
    const blocks = marked.lexer(content.text);
    const parts = [];
    let prose = '';
    for (const [index, block] of blocks.entries()) {
      if (block.type === 'code' && block.lang === 'work-plan' && streaming) {
        parts.push(
          <Fragment key={index}>
            {prose.trim() && (
              <ChatMessageMarkdown content={prose} className="content" onPlace={onPlace} />
            )}
            <WorkPlanLoading />
          </Fragment>,
        );
        prose = '';
        continue;
      }
      const plan = block.type === 'code' && block.lang === 'work-plan' && readWorkPlan(block.text);
      if (!plan) {
        prose += block.raw;
        continue;
      }
      const confirmed = planReceipts?.find(
        (split) =>
          (split.body.match(/^【原草案名称】\n([^\n]+)/m)?.[1] || split.title) ===
          plan.title.trim(),
      );
      parts.push(
        <Fragment key={index}>
          {prose.trim() && (
            <ChatMessageMarkdown content={prose} className="content" onPlace={onPlace} />
          )}
          <WorkPlan
            plan={plan}
            drafts={planDrafts}
            draftKey={storageKey && storageKey + ':' + index}
            confirmed={confirmed}
            subagentModels={subagentModels}
            scope={workScope}
            send={sendWorkPlan}
            prepare={sendWorkPlan && onContinue}
            readOnlyMessage={workPlanReadOnlyMessage}
          />
        </Fragment>,
      );
      prose = '';
    }
    if (parts.length)
      return (
        <>
          {parts}
          {prose.trim() && (
            <ChatMessageMarkdown content={prose} className="content" onPlace={onPlace} />
          )}
        </>
      );
  }
  // i18n-ignore: Only expand submitted /work confirmations from the transcript.
  if (commandLabels && text.trimStart().startsWith('/work 我已确认')) {
    const splits = submittedWorkSplits(text);
    if (splits.length)
      return (
        <>
          {splits.map((split, index) => {
            const record = planProgress?.records.find(
              (row) =>
                row.title === split.title && row.body === split.body && row.scope === split.scope,
            );
            return (
              <WorkConfirmation
                key={index}
                split={split}
                record={record}
                overviews={record ? planProgress?.targets : undefined}
                open={onPlace && ((id) => onPlace({ view: 'work', id }))}
              />
            );
          })}
        </>
      );
  }
  if (intelligentUI)
    return (
      <IntelligentAnswer
        messageId={messageId}
        text={content.text}
        streaming={streaming}
        onPlace={onPlace}
        storageKey={storageKey}
        onContinue={onContinue}
        onSnapshot={onSnapshot}
        onEdit={onEdit}
      />
    );
  if (commandLabels)
    return (
      <CommandMessageMarkdown
        feedback={feedbackCommand}
        content={content.text}
        className="content"
        onPlace={onPlace}
      />
    );
  return (
    <ChatMessageMarkdown
      content={content.text}
      className={`content${streaming ? ' stream-cursor' : ''}`}
      onPlace={onPlace}
      streaming={streaming}
    />
  );
}
