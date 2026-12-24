import { t } from '../locales/work';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { WorkEndpoint, LaunchTransport, WorkState } from './runtime';

export async function portalCapability(runtime: WorkEndpoint) {
  if (!runtime.pid) return;
  const [ready, capability] = await Promise.all(
    ['.portal-ready.json', '.portal-work.json'].map((file) =>
      readFile(path.join(runtime.directory, file), 'utf8').then(JSON.parse),
    ),
  );
  if (
    ready.pid !== runtime.pid ||
    capability.pid !== runtime.pid ||
    !ready.nonce ||
    capability.nonce !== ready.nonce ||
    !Number.isInteger(capability.port) ||
    capability.port < 1 ||
    capability.port > 65535 ||
    typeof capability.token !== 'string'
  )
    return;
  return capability;
}

export async function portalRequest(
  ctx: WorkState,
  runtime: WorkEndpoint,
  pathname: string,
  input: object,
  signal: AbortSignal,
  headers: Record<string, string>,
  launch?: Pick<
    LaunchTransport,
    'submission' | 'key' | 'submissionId' | 'beforePortalSubmit' | 'onSubmit'
  >,
) {
  const capability = await portalCapability(runtime);
  const changed = () =>
    Response.json({ error: t('portalChangedTryAgain') }, { status: 409, headers });
  if (!ctx.host.isCurrentRuntime(runtime)) return changed();
  if (!capability) return Response.json({ error: t('workApiMissing') }, { status: 503, headers });
  // Only task submissions require executor policy support. Receipts and recovery
  // still have to reach the Portal that owns an earlier run.
  if (
    (pathname === '/api/subagent/tasks' ||
      /^\/api\/subagent\/tasks\/[^/]+\/(messages|retry|steer)$/.test(pathname)) &&
    capability.executorPermissions !== true &&
    ctx.host.bridge?.permissionSettings('internal').permission === 'supervised'
  )
    return Response.json({ error: t('portalPermissionUnsupported') }, { status: 409, headers });
  if ('modelSelection' in input && capability.modelSelection !== true)
    return Response.json({ error: t('portalModelUnsupported') }, { status: 400, headers });
  if (launch?.beforePortalSubmit) {
    await launch.beforePortalSubmit(
      (typeof capability.launchAdmission === 'string' && capability.launchAdmission) || undefined,
    );
  }
  if (!ctx.host.isCurrentRuntime(runtime)) return changed();
  if (launch?.submission) {
    await launch.submission.admit();
    // The caller may have already received a pending receipt when Portal replies.
    signal = AbortSignal.timeout(60_000);
  }
  const binary = input instanceof ReadableStream;
  const request: RequestInit & { duplex?: 'half' } = {
    method: 'POST',
    body: binary ? input : JSON.stringify(input),
    ...(binary && { duplex: 'half' as const }),
    headers: {
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
      Authorization: `Bearer ${capability.token}`,
      ...(launch?.submissionId ? { 'X-Work-Submission': launch.submissionId } : {}),
      ...(launch?.key ? { 'X-Work-Launch': launch.key } : {}),
    },
    signal,
    redirect: 'error',
  };
  if (!ctx.host.isCurrentRuntime(runtime)) return changed();
  signal.throwIfAborted();
  launch?.onSubmit?.();
  const response = await ctx.fetcher(`http://127.0.0.1:${capability.port}${pathname}`, request);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: {
      ...headers,
      'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
    },
  });
}
