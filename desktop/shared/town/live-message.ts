import { t as sharedText } from '../locales/common';
import { t } from '../locales/town';
import type { TownLiveAuthReason, TownLiveFailure, TownLiveIssue, TownLiveState } from './types';

export function townAuthText(reason?: TownLiveAuthReason) {
  if (reason === 'missing') return t('missingCredentials');
  if (reason === 'invalid') return t('invalidCredentials');
  return reason ? t(reason) : t('authenticationFailed');
}

export function liveFailureText(failure: TownLiveFailure) {
  return typeof failure === 'number' ? t('sseHttpError', { status: failure }) : t(failure);
}

// Keep the original message for diagnostics and older clients. The UI can
// translate the same failure again without reconnecting or changing its trace.
export function liveIssueText(issue: TownLiveIssue) {
  if (issue.kind === 'auth-error') {
    const message = townAuthText(issue.authReason);
    return issue.traceId
      ? `${message} ${sharedText('traceId', { traceId: issue.traceId })}`
      : message;
  }
  return t('reconnecting', { failure: liveFailureText(issue.failure), traceId: issue.traceId });
}

export function restoringText(waitingFor: TownLiveState['waitingFor']) {
  if (waitingFor === 'being') return t('waitingForBeing');
  if (waitingFor === 'storage') return t('decryptFailed');
  return t('restoringConnection');
}

export function liveStatusText(state: TownLiveState) {
  if (state.issue) return liveIssueText(state.issue);
  if (state.phase === 'restoring') return restoringText(state.waitingFor);
  if (state.phase === 'connecting') return t('confirmingIdentity');
  if (state.phase === 'unpaired') return t('unpaired');
  return state.message;
}
