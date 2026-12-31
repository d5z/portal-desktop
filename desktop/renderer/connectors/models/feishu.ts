import type { FeishuBot, FeishuReadTool } from '../../../shared/home/feishu';
import type { PersonalView } from '../../../shared/home/feishu-cli';
import { t } from '../../locales/home';

const statusKeys = {
  not_connected: 'fsNotConnected',
  pending: 'fsPending',
  check_app: 'fsCheck',
  expired: 'fsExpired',
  starting: 'fsStarting',
  connected: 'fsOnline',
  disabled: 'fsStopped',
  offline: 'fsOffline',
} as const;

export function feishuStatus(
  state: keyof typeof statusKeys,
  publication?: FeishuBot['publication_status'],
) {
  switch (publication) {
    case 'reviewing':
      return t('fsReviewing');
    case 'unpublished':
      return t('fsUnpublished');
    case 'rejected':
      return t('fsRejected');
    case 'unknown':
      return t('fsPublishUnknown');
    case 'updating':
      return t('fsUpdating');
  }
  return t(statusKeys[state]);
}

const personalStatusKeys = {
  not_connected: 'fcReady',
  unavailable: 'fcStatusOff',
  creating: 'fsPending',
  app_ready: 'fcAuthorize',
  pending: 'fsPending',
  connected: 'fcActive',
  expired: 'fsExpired',
} as const;

export function personalStatus(view: PersonalView) {
  if (view.state === 'connected' && view.account) return view.account;
  return t(personalStatusKeys[view.state]);
}

export function feishuStartingHint(publication?: FeishuBot['publication_status']) {
  switch (publication) {
    case 'unpublished':
      return t('fsUnpublishedHint');
    case 'reviewing':
      return t('fsReviewingHint');
    case 'rejected':
      return t('fsRejectedHint');
    case 'unknown':
      return t('fsPublishUnknownHint');
    default:
      return t('fsStartingHint');
  }
}

const scopes: Record<FeishuReadTool, string> = {
  list_chats: 'im:chat:read',
  search_chats: 'im:chat:read',
  list_messages: 'im:message:readonly + im:message.group_msg',
  get_message: 'im:message:readonly + im:message.group_msg',
  get_wiki_node: 'wiki:node:read',
  fetch_document: 'docx:document:readonly',
};

export function botAccessDenied(error: unknown) {
  return (
    !!error &&
    typeof error === 'object' &&
    'status' in error &&
    error.status === 403 &&
    'code' in error &&
    (error.code === 'access_denied' || error.code === 'insufficient_scope')
  );
}

export function feishuError(error: unknown, operation?: FeishuReadTool | 'begin') {
  if (botAccessDenied(error)) return t('fsAccessHint');
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'network':
      return t('fsNetworkError');
    case 'feishu_bot_permission_denied':
      return operation && operation !== 'begin'
        ? t('fsScope', { scope: scopes[operation] })
        : t('fsDenied');
    case 'feishu_bot_no_being':
      return t('fsNoBeing');
    case 'home_session_changed':
    case 'feishu_bot_changed':
      return t('fsChanged');
    case 'feishu_bot_invalid_credentials':
      return t('fsCredentials');
    case 'feishu_bot_in_use':
      return t('fsInUse');
    case 'feishu_bot_profile_unavailable':
      return t('fsProfile');
    case 'feishu_gateway_unavailable':
      return t('fsGateway');
    case 'feishu_bot_unavailable':
      return t('fsUnavailable');
    default:
      if (operation === 'begin') return t('fsCreateFailed');
      return operation ? t('fsReadFailed') : t('fsError');
  }
}
