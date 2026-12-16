import { localized } from '../../shared/i18n';
import { t } from '../locales/portal';
import { t as statusText } from '../../shared/locales/portal';
import { t as commonText } from '../shared/locales/common';
import type { Snapshot } from '../../shared/types';

const phases = localized(
  () =>
    ({
      running: { label: t('cloudConnectionUnconfirmed'), tone: 'pending' },
      connected: { label: commonText('connected'), tone: 'healthy' },
      stopped: { label: t('notStarted'), tone: 'neutral' },
      starting: { label: t('startingStatus'), tone: 'pending' },
      reconnecting: { label: t('reconnecting'), tone: 'pending' },
      stopping: { label: t('stoppingStatus'), tone: 'pending' },
      external: { label: t('instanceConflict'), tone: 'error' },
      error: { label: t('error'), tone: 'error' },
    }) as const,
);

export function portalMessageText(state: Pick<Snapshot['portal'], 'message' | 'messageKey'>) {
  return state.messageKey ? statusText(state.messageKey) : state.message;
}

export function portalStatus(snapshot?: Pick<Snapshot, 'settings' | 'portal'>) {
  const state = snapshot?.portal;
  if (!state) return { label: t('loadingStatus'), tone: 'neutral', message: '' };
  if (
    state.phase === 'connected' &&
    (!state.beingEndpoint || state.beingEndpoint !== snapshot.settings.endpoint)
  ) {
    return { ...phases().running, message: t('connectionUnconfirmed') };
  }
  return { ...phases()[state.phase], message: portalMessageText(state) };
}

export function portalDisplayName(snapshot?: Snapshot) {
  const state = snapshot?.portal;
  if (
    state &&
    state.phase !== 'stopped' &&
    snapshot?.settings.endpoint &&
    state.beingEndpoint === snapshot.settings.endpoint &&
    state.portalName
  )
    return state.portalName;
  if (!state || ['stopped', 'error', 'external'].includes(state.phase))
    return snapshot?.settings.portalName || t('localPortal');
  return t('localPortalNameUnconfirmed');
}

export function PortalStatus({
  status,
  id,
}: {
  status: ReturnType<typeof portalStatus>;
  id?: string;
}) {
  return (
    <span id={id} className="portal-status" data-tone={status.tone}>
      <span className="portal-status-dot" aria-hidden="true" />
      {status.label}
    </span>
  );
}
