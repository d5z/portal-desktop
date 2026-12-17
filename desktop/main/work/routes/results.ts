import { workInputs } from '../../../shared/work/domain';
import { t } from '../../locales/work';
import { pluginWorkResult } from '../plugin-views';
import { AgentError } from '../../agent-bridge/protocol';
import type { PluginWorkResultPage } from '../../../../plugins/sdk';
import { workReadDelivery, workReadExcerpt, workReadPage, workReadText } from '../reads';
import { resultPage, resultWithPortalCallback } from '../queries/results';
import type { WorkEndpoint, WorkState } from '../runtime';

export const workResultPath =
  /^\/api\/work\/results\/(?!read(?:\/|$))((?:[A-Za-z0-9_:-]|%3[Aa]){1,320})(?:\/files\/(\d+))?$/;

export function workSourceResponse(
  sceneId: string | undefined,
  seq: number | undefined,
  headers: Record<string, string>,
) {
  if (!sceneId) throw new AgentError(t('sourceConversationUnavailable'), 404);
  return Response.json({ sceneId, seq }, { headers });
}

export async function resultRequest(
  ctx: WorkState,
  request: Request,
  runtime: WorkEndpoint,
  headers: Record<string, string>,
  url: URL,
  view: string | null,
): Promise<Response> {
  const resultPath = workResultPath.exec(url.pathname);
  if (resultPath) {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers });
    const data = await ctx.items.read(runtime.endpoint);
    const result = data.results.find((row) => row.id === decodeURIComponent(resultPath[1]));
    if (!result) throw new AgentError(t('resultNotFound'), 404);
    if (resultPath[2] !== undefined) {
      const file = result.files?.[Number(resultPath[2])];
      if (!file) throw new AgentError(t('archivedFileNotFound'), 404);
      return Response.json({ path: file.path }, { headers });
    }
    if (view === 'source') {
      const item = data.items.find((row) => row.id === result.workItemId);
      return workSourceResponse(
        item?.chatSource?.sceneId || result.sceneId,
        item?.chatSource?.seq,
        headers,
      );
    }
    if (view === 'detail') {
      const meta = workReadDelivery(result);
      const owner = data.items.find((item) => item.id === result.workItemId);
      const inputs = owner ? workInputs(owner, result.taskId, data.items) : [];
      const rows = [
        { ...meta, field: 'delivery', goal_revision: result.goalRevision },
        ...inputs.map((input) => ({ ...input, field: 'input', id: 'input:' + input.itemId })),
        ...workReadText('summary', 'summary', result.summary),
        ...(result.files || []).map((file, index) => ({
          id: `file:${index}`,
          field: 'file',
          name: workReadExcerpt(file.name, 180),
          bytes: file.bytes,
          sha256: file.sha256,
          path: file.path,
          source: file.source,
          url: `beings://desktop/api/work/results/${encodeURIComponent(result.id)}/files/${index}`,
        })),
      ];
      return Response.json(workReadPage(rows, url.searchParams.get('cursor')), { headers });
    }
    return Response.json(
      pluginWorkResult(resultWithPortalCallback(result, data.items, data.results), data.items),
      { headers },
    );
  }
  if (url.pathname === '/api/work/results' && request.method === 'GET') {
    const data = await ctx.items.read(runtime.endpoint);
    if (view === 'summary') {
      const item = url.searchParams.get('item_id');
      const scene = request.headers.get('X-Work-Scene');
      if (item !== null && !data.items.some((row) => row.id === item))
        throw new AgentError(t('workItemNotFound'), 404);
      const rows = data.results
        .filter(
          (row) =>
            row.deliveryVersion !== undefined &&
            (item !== null ? row.workItemId === item : !scene || row.sceneId === scene),
        )
        .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
        .map(workReadDelivery);
      return Response.json(workReadPage(rows, url.searchParams.get('cursor')), { headers });
    }
    const page = resultPage(data.results, url.searchParams.get('before'), data.items);
    if (view === 'overview') {
      const result: PluginWorkResultPage = {
        ...page,
        entries: page.entries.map((row) => pluginWorkResult(row, data.items)),
      };
      return Response.json(result, { headers });
    }
    return Response.json(page, { headers });
  }
  if (url.pathname === '/api/work/results/read' && request.method === 'POST') {
    const { id } = await request.json();
    await ctx.items.update(runtime.endpoint, (data) => {
      const result = data.results.find((row) => row.id === id);
      if (!result) throw new AgentError(t('resultNotFound'), 404);
      result.read = true;
    });
    return Response.json({ id }, { headers });
  }
  return new Response(null, { status: 405, headers });
}
