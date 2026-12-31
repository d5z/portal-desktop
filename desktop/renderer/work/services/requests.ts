import { t } from '../../locales/work';
import { WorkRequestTooLarge } from '../../../shared/work/request-size';
import {
  WorkSubmissionRejected,
  workFailureReason,
  workPlanVersionHeader,
} from '../../../shared/work/domain';

export function workRequests(endpoint: () => string) {
  async function request<T>(
    path = '',
    body?: object,
    resource = 'tasks',
    sceneId?: string,
    { planVersion, fresh }: { planVersion?: string; fresh?: boolean } = {},
  ): Promise<T> {
    const response = await fetch(
      `beings://desktop${resource === 'imports' ? '/api/work/imports' : `/api/subagent/${resource}`}${path}`,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          'X-Being-Endpoint': endpoint(),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(sceneId ? { 'X-Work-Scene': sceneId } : {}),
          ...(planVersion ? { [workPlanVersionHeader]: planVersion } : {}),
          ...(fresh ? { 'Cache-Control': 'no-cache' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    if (response.status === 413 && body && resource === 'tasks')
      throw new WorkRequestTooLarge(await workFailureReason(response));
    if (!response.ok && resource === 'tasks') {
      const message = t('workRequestFailed', {
        status: response.status,
        value: await workFailureReason(response),
      });
      if (body && [401, 402, 403, 404, 429].includes(response.status))
        throw new WorkSubmissionRejected(message);
      throw new Error(message);
    }
    if (!response.ok)
      throw new Error(
        resource === 'projects'
          ? t('addFolderFailed', { status: response.status })
          : t('checkExecutorConnection', { status: response.status }),
      );
    return response.json();
  }
  async function workRequest<T>(
    path: string,
    method = 'GET',
    body?: object,
    resource: 'work' | 'subagent' = 'work',
    {
      sceneId,
      signal,
      planVersion,
    }: { sceneId?: string; signal?: AbortSignal; planVersion?: string } = {},
  ): Promise<T> {
    const response = await fetch(`beings://desktop/api/${resource}/${path}`, {
      method,
      signal,
      headers: {
        'X-Being-Endpoint': endpoint(),
        ...(sceneId ? { 'X-Work-Scene': sceneId } : {}),
        ...(planVersion ? { [workPlanVersionHeader]: planVersion } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
    });
    if (
      response.status === 413 &&
      method === 'POST' &&
      (path.endsWith('/runs') || path === 'blockers')
    )
      throw new WorkRequestTooLarge(await workFailureReason(response));
    const value = response.headers.get('Content-Type')?.includes('application/json')
      ? await response.json()
      : { error: await response.text() };
    if (!response.ok) {
      if (response.status === 404 && value.error === 'Not found')
        throw new Error(t('workEndpointMissing'));
      throw new Error(value.error || t('workRequestStatus', { status: response.status }));
    }
    return value;
  }
  return { request, workRequest };
}
