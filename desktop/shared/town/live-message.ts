import { t as sharedText } from '../locales/common';
import { t } from '../locales/town';
import type { TownLiveFailure, TownLiveIssue, TownLiveState } from './types';

export function liveFailureText(failure: TownLiveFailure) {
  return typeof failure === 'number' ? t('sseHttpError', { status: failure }) : t(failure);
}

// Keep the original message for diagnostics and older clients. The UI can
// translate the same failure again without reconnecting or changing its trace.
export function liveIssueText(issue: TownLiveIssue) {
  return issue.kind === 'auth-error'
    ? t('authExpired', {
        trace: issue.traceId ? ` ${sharedText('traceId', { traceId: issue.traceId })}` : '',
      })
    : t('reconnecting', { failure: liveFailureText(issue.failure), traceId: issue.traceId });
}

export function liveStatusText(state: TownLiveState) {
  if (state.issue) return liveIssueText(state.issue);
  if (state.phase === 'connecting') return t('confirmingIdentity');
  if (state.phase === 'unpaired') return t('unpaired');
  return state.message;
}
