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
  launch?: LaunchTransport,
) {
  const capability = await portalCapability(runtime);
  if (!capability || (pathname === '/api/work/checks' && capability.workChecks !== true))
    return Response.json({ error: t('workApiMissing') }, { status: 503, headers });
  // Only task submissions require executor policy support. Receipts and recovery
  // still have to reach the Portal that owns an earlier run.
  const startsTurn =
    pathname === '/api/subagent/tasks' ||
    /^\/api\/subagent\/tasks\/[^/]+\/(messages|retry)$/.test(pathname);
  if (
    (startsTurn || /^\/api\/subagent\/tasks\/[^/]+\/steer$/.test(pathname)) &&
    capability.executorPermissions !== true &&
    ctx.host.bridge?.permissionSettings('internal').permission === 'supervised'
  )
    return Response.json({ error: t('portalPermissionUnsupported') }, { status: 409, headers });
  if ('modelSelection' in input && capability.modelSelection !== true)
    return Response.json({ error: t('portalModelUnsupported') }, { status: 400, headers });
  // Older Portals reject unknown JSON fields. They still receive the readable
  // follow-up and exact result reference in the summary.
  if (
    pathname === '/api/subagent/results' &&
    capability.workReceipts !== true &&
    'receipt' in input
  ) {
    const { receipt: _receipt, ...legacy } = input;
    input = legacy;
  }
  if (launch?.onPortalSend)
    await launch.onPortalSend(
      (typeof capability.launchAdmission === 'string' && capability.launchAdmission) || undefined,
    );
  const current = ctx.current();
  if (current.endpoint !== runtime.endpoint || current.pid !== runtime.pid)
    return Response.json({ error: t('portalChangedTryAgain') }, { status: 409, headers });
  if (launch?.submission) {
    await launch.submission.admit();
    // The caller may have already received a pending receipt when Portal replies.
    signal = AbortSignal.timeout(60_000);
  }
  const binary = input instanceof ReadableStream ? input : undefined;
  const request: RequestInit & { duplex?: 'half' } = {
    method: 'POST',
    body: binary ?? JSON.stringify(input),
    ...(binary && { duplex: 'half' as const }),
    headers: {
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
      Authorization: `Bearer ${capability.token}`,
      ...(launch?.key ? { 'X-Work-Launch': launch.key } : {}),
      // Portal resolves inherited selections before applying this to a gateway default.
      ...(startsTurn && ctx.host.useGatewayDefault?.() ? { 'X-Work-Gateway-Default': '1' } : {}),
    },
    signal,
    redirect: 'error',
  };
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
