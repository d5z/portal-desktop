import type { HomeComputer } from '../desktop/shared/home/api';
import { portalRequest, type Portal } from './portal';

export async function handoff(
  { portal, user }: { portal: Portal; user: string },
  computer: HomeComputer,
  tab: Window,
  signal: AbortSignal,
) {
  if (tab.closed) throw Error();
  const target = new URL('desktop/web/start', portal.api);
  const options = { promptOnReauth: false };
  const grant = await portalRequest(
    portal,
    '/v1/me/computer/desktop-handoff',
    signal,
    user,
    {},
    'POST',
    options,
  );
  const latest = await portalRequest(
    portal,
    '/v1/me/computer',
    signal,
    user,
    undefined,
    'GET',
    options,
  );
  signal.throwIfAborted();
  if (
    latest.id !== computer.id ||
    latest.generation !== computer.generation ||
    latest.status !== 'running' ||
    grant.handoff_url !== target.href ||
    typeof grant.handoff !== 'string' ||
    !grant.handoff ||
    !(Date.parse(grant.expires_at) > Date.now()) ||
    tab.closed ||
    tab.document.URL !== 'about:blank'
  )
    throw Error();
  const doc = tab.document;
  const policy = doc.createElement('meta');
  policy.name = 'referrer';
  policy.content = 'strict-origin';
  doc.head.append(policy);
  const form = doc.createElement('form');
  form.method = 'post';
  form.action = target.href;
  const field = doc.createElement('input');
  field.type = 'hidden';
  field.name = 'handoff';
  field.value = grant.handoff;
  form.append(field);
  doc.body.append(form);
  form.submit();
}
