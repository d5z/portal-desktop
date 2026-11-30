/**
 * The single door between the Work interface and the task contract.
 *
 * Everything here is re-exported from `desktop/shared/work`; nothing is implemented in this file.
 * A task's state, who has to move next and why are derived in one place, `workState()` in
 * `desktop/shared/work`, which is also what the backend runs. No interface file imports
 * `desktop/shared/work` for these names directly.
 */
import type { WorkDecision, WorkEvent, WorkItem, WorkItemView, WorkVerdict } from '../../../shared/work';

export type {
  WorkAssignee, WorkDeliveryFile, WorkExecutionVersion, WorkGoal, WorkGoalDraft, WorkGoalOwnerDraft, WorkHumanChange, WorkItem, WorkItemFields, WorkModelSelection, WorkResult,
  WorkOwner, WorkOwnerKind, WorkSource, WorkWaiting, WorkWaitingKind, WorkDeliveryRef, WorkCriterion, WorkVerdict, WorkVerdictResult,
  WorkDecision, WorkDecisionOption, WorkDecisionStatus, WorkEvent, WorkEventType, WorkEventActor, WorkEventCause, WorkUiState, WorkNextActor, WorkStateInput,
  WorkItemState, WorkItemView, WorkClosed, WorkEndOutcome, WorkLastEnd, WorkWaitHandle, WorkAuthRule, WorkTouch,
  WorkSettingsView, WorkSettingMeta, WorkSettingChange, WorkKeywordChange, WorkProjectChange, WorkKeywordTouch, WorkDelivery, WorkFailure,
} from '../../../shared/work';
export {
  workOwnerKinds, workSources, workWaitingKinds, workVerdictResults, workDecisionStatus, workEventTypes, workUiStates,
  workUiState, workNextActor, workStateReason, workItemState, workUiStateOrder, workFailedRuns, workFailedLead, workNoError, workEndOutcomes, workUnpassedResults,
  workSelfExecutor, workSelfRun, workDecisionWithdrawn, workTouches, workTouchKinds, workRuleCovers, workSettings, workSettingRefusals, workThresholdChoices, workThresholdOptions,
  workStartButton, workStartedWith, workBuiltInExecutor, workDispatchedTo, workNamed, workUpdateWords, workHumanChanges, workHumanCause,
  workUnreachableWords, workFailureSentence, workSaidMore, workNotStartedLead, workFirstSentence,
} from '../../../shared/work';

/** The fields the task contract added to a task. Every one is optional, so records written before them still read. */
export type WorkItemAdditions = Pick<WorkItem, 'owner' | 'ownerHistory' | 'waiting' | 'criteria' | 'lastSource' | 'latestDelivery' | 'workdirPolicy'>;
/** What the task contract added next to the tasks. */
export interface WorkDataAdditions { events?: WorkEvent[]; decisions?: WorkDecision[]; verdicts?: WorkVerdict[]; eventSeq?: number }
/**
 * A task as the interface reads it. A task from the task service carries the state derived there (`uiState`, `label`, `nextActor`,
 * `stateReason`), and the interface shows it as given. A sample task has no service behind it, so `workItemState` derives its state.
 */
export type WorkViewItem = WorkItem | WorkItemView;
