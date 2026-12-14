import type { DshMissingClient, DshPlugin } from '../../../shared/plugins/dsh';
import { listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/plugins';

export type ClientError = string | DshMissingClient;

export function clientErrorMessage(error: ClientError) {
  if (typeof error === 'string') return error;
  const ids = error.ids.join(listSeparator);
  return error.kind === 'module'
    ? t('missingClientModule', { ids })
    : t('missingClientService', { ids });
}

export function pluginIssue(plugin: DshPlugin, clientError?: ClientError) {
  const missing = plugin.missingServices?.join(listSeparator);
  const missingClient = typeof clientError === 'object' ? clientError : plugin.missingClient;
  const reason = missing
    ? t('missingHostServices', { missing })
    : missingClient
      ? clientErrorMessage(missingClient)
      : undefined;
  if (reason) return { title: t('incompatibleVersion'), reason, detail: undefined };
  const detail = plugin.error || (typeof clientError === 'string' ? clientError : undefined);
  if (detail || (plugin.enabled && ['error', 'blocked'].includes(plugin.status))) {
    return {
      title: t('pluginFailedToLoad'),
      reason: t('startupRemedy'),
      detail: detail?.replace(/^Error:\s*/, ''),
    };
  }
}

export function startupPluginNotice(plugins: DshPlugin[], errors: Record<string, ClientError>) {
  const failures = plugins.filter((p) => p.enabled && pluginIssue(p, errors[p.id]));
  if (!failures.length) return;
  const first = failures[0],
    issue = pluginIssue(first, errors[first.id])!;
  return failures.length === 1
    ? t('startupFailure', { id: first.id, title: issue.title, reason: issue.reason })
    : t('failedCount', { length: failures.length });
}
