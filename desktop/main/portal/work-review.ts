import { createHash, randomUUID } from 'node:crypto';
import { AgentError } from '../agent-bridge/types';
import type { WorkChatSource, WorkItem } from '../../shared/work';
import {
  currentDeliveryVerdict, deliveryItemVersions, sameReviewVersions, workReviewMaterials, workReviewPlanVersion,
  type DeliveryCheck, type DeliveryContent, type DeliveryVersion, type ReviewVerdict, type WorkReview,
} from '../../shared/work-review';
import type { WorkData } from './work-items';
import { workRecordText } from './work-records';

export const emptyWorkReview = (): WorkReview => ({ revision: 0, items: [], versions: [], checks: [], verdicts: [], adoptions: [], requests: [] });
export const reviewHash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export function reviewVersion(data: WorkData, taskId: string, versionId: unknown) {
  const version = data.reviews?.[taskId]?.versions.find(row => row.id === versionId);
  if (!version) throw new AgentError('找不到指定的成果版本。', 404);
  return version;
}

export function reviewContent(data: WorkData, version: DeliveryVersion): Exclude<DeliveryContent, { kind: 'reference' }> {
  let content = version.content;
  while (content.kind === 'reference') content = reviewVersion(data, content.taskId, content.versionId).content;
  return content;
}

function checkSelection(review: WorkReview, check: DeliveryCheck, values: unknown) {
  if (!Array.isArray(values) || values.length !== check.itemIds.length || new Set(values).size !== values.length)
    throw new AgentError('请为这个检查项选齐并指定成果版本。', 400);
  const selected = check.itemIds.map(itemId => review.versions.find(row => row.itemId === itemId && values.includes(row.id)));
  if (selected.some(row => !row)) throw new AgentError('所选版本不属于此检查范围。', 409);
  return selected.map(row => row!.id);
}

export function missingDeliveryRequirements(item: WorkItem, review: WorkReview) {
  const active = review.items.filter(row => !row.retired);
  const problems = active.filter(row => row.required && !deliveryItemVersions(review, row).adopted).map(row => row.name + ' 尚未采纳');
  for (const check of review.checks.filter(row => row.required)) {
    const versions = check.itemIds.map(id => review.adoptions.filter(row => row.itemId === id).at(-1)?.versionId || '');
    if (currentDeliveryVerdict(review, check, versions, workReviewPlanVersion(item), workReviewMaterials(item))?.verdict !== 'pass')
      problems.push(check.name + ' 尚未通过');
  }
  return problems;
}

export interface PreparedDelivery { content: DeliveryContent; resultId?: string; runId?: string; source?: WorkChatSource; staged?: boolean; planVersion?: number; materials?: string[] }

export function applyWorkReview(data: WorkData, item: WorkItem, input: Record<string, unknown>, actor: 'user' | 'being', prepared?: PreparedDelivery, observedTool?: { text: string; passed: boolean }) {
  const review = data.reviews?.[item.id] || emptyWorkReview();
  const check = review.checks.find(row => row.id === input.checkId);
  if (actor === 'being' && input.action !== 'publish' && input.action !== 'request-review' &&
    !(input.action === 'verdict' && check?.assessor === 'being'))
    throw new AgentError('只有有权判定或采纳的人能执行此操作。', 403);
  if (typeof input.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(input.requestId))
    throw new AgentError('缺少原提交标识。', 400);
  const { expectedRevision, requestId, ...payload } = input;
  const fingerprint = reviewHash(JSON.stringify({ actor, payload }));
  const prior = review.requests.find(row => row.id === requestId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new AgentError('原提交标识已用于其他操作。', 409);
    return review;
  }
  if (expectedRevision !== review.revision || input.planVersion !== workReviewPlanVersion(item) ||
    !Array.isArray(input.materials) || !sameReviewVersions(input.materials, workReviewMaterials(item)))
    throw new AgentError('成果、要求或资料已变化，请重新查看后提交。', 409);

  const at = Date.now();
  const planVersion = workReviewPlanVersion(item);
  const materials = workReviewMaterials(item);
  const target = review.items.find(row => row.id === input.itemId && !row.retired);
  if (input.action === 'item') {
    const name = workRecordText(input.name, '交付项', 160, true);
    const destination = workRecordText(input.destination, '交回位置', 260, true);
    const bundle = workRecordText(input.bundle ?? '', '成套范围', 120);
    if (input.itemId && !target) throw new AgentError('找不到原交付项。', 404);
    if (review.items.some(row => row.id !== target?.id && !row.retired && row.name === name)) throw new AgentError('已有同名交付项。', 409);
    if (target) Object.assign(target, { name, destination, bundle, required: input.required !== false });
    else review.items.push({ id: randomUUID(), name, destination, bundle, required: input.required !== false });
  } else if (input.action === 'publish') {
    if (!target || !prepared) throw new AgentError('交付项或可核对的内容不存在。', 404);
    if (prepared.resultId && review.versions.some(row => row.itemId === target.id && row.resultId === prepared.resultId &&
      JSON.stringify(row.content) === JSON.stringify(prepared.content))) return review;
    const number = Math.max(0, ...review.versions.filter(row => row.itemId === target.id).map(row => row.number)) + 1;
    const { name, destination, required, bundle } = target;
    review.versions.push({ ...prepared, id: randomUUID(), itemId: target.id, number, agreement: { name, destination, required, bundle },
      planVersion: prepared.planVersion || planVersion, materials: prepared.materials || materials, at, actor });
  } else if (input.action === 'check') {
    if (input.checkId && !check) throw new AgentError('找不到原检查项。', 404);
    if (!Array.isArray(input.itemIds) || !input.itemIds.length || new Set(input.itemIds).size !== input.itemIds.length ||
      !input.itemIds.every(id => review.items.some(row => row.id === id && !row.retired)))
      throw new AgentError('请选择检查涉及的交付项。', 400);
    const fields = { name: workRecordText(input.name, '检查项', 160, true), criterion: workRecordText(input.criterion, '通过条件', 1600, true),
      evidence: workRecordText(input.evidence, '证据要求', 1000, true), itemIds: input.itemIds as string[], required: input.required !== false };
    const assessor = input.assessor === 'being' ? 'being' as const : 'user' as const;
    const expectedTool = assessor === 'being' ? workRecordText(input.expectedTool, '实际检查工具', 100, true) : undefined;
    const expectedOutput = assessor === 'being' ? workRecordText(input.expectedOutput, '通过时实际出现的工具输出', 180, true) : undefined;
    if (check) {
      const { version, name, criterion, evidence, required, itemIds } = check;
      (check.history ??= []).push({ name, criterion, evidence, required, itemIds, version, at });
      Object.assign(check, fields, { assessor, expectedTool, expectedOutput, version: version + 1, request: undefined });
    } else review.checks.push({ id: randomUUID(), version: 1, assessor, expectedTool, expectedOutput, ...fields });
  } else if (input.action === 'verdict' || input.action === 'request-review' || input.action === 'carry') {
    if (!check || input.checkVersion !== check.version) throw new AgentError('请重新核对检查条件。', 409);
    const versions = checkSelection(review, check, input.versions);
    if (input.action === 'request-review') {
      if (check.assessor === 'being') throw new AgentError('这项检查已明确交给 Being，请先核对工具回执。', 409);
      if (currentDeliveryVerdict(review, check, versions, planVersion, materials)) throw new AgentError('这组成果已有实际判定。', 409);
      if (check.request?.planVersion === planVersion && sameReviewVersions(check.request.materials, materials) &&
        sameReviewVersions(check.request.versions, versions)) return review;
      check.request = { versions, planVersion, materials, at };
    } else {
      const evidence = observedTool?.text || workRecordText(input.evidence, '实际证据、所查范围或报错', 4000, true);
      const location = workRecordText(input.location ?? '', '原件位置', 800);
      let verdict = input.verdict as ReviewVerdict;
      const method = input.method === 'tool' ? 'tool' : 'human';
      if (actor === 'being' && (method !== 'tool' || !observedTool || verdict !== (observedTool.passed ? 'pass' : 'unverified')))
        throw new AgentError('请按实际工具输出登记核验结论。', 403);
      let evidenceResultId: string | undefined;
      if (method === 'tool') {
        const result = data.results.find(row => row.id === input.evidenceResultId && row.workItemId === item.id);
        if (!result) throw new AgentError('工具证据须来自此工作的实际回执。', 409);
        if (result.status !== 'done' && verdict !== 'unverified') throw new AgentError('工具没有跑完，只能记录未核实。', 409);
        evidenceResultId = result.id;
      }
      let carriedFrom: string | undefined;
      if (input.action === 'carry') {
        const original = review.verdicts.find(row => row.id === input.from && row.checkId === check.id && row.verdict === 'pass' &&
          row.checkVersion === check.version && row.planVersion === planVersion && sameReviewVersions(row.materials, materials));
        if (!original || original.versions.length !== versions.length) throw new AgentError('原检查口径或材料已变化，需复核。', 409);
        const hashes = (ids: string[]) => ids.map(id => {
          const content = reviewContent(data, review.versions.find(row => row.id === id)!);
          return content.kind === 'file' ? content.file.sha256 : content.kind === 'text' ? content.sha256 : '';
        });
        const before = hashes(original.versions);
        if (before.some(hash => !hash) || !sameReviewVersions(before, hashes(versions))) throw new AgentError('不能证明原件内容未变，请重新检查。', 409);
        carriedFrom = original.id;
        verdict = 'pass';
      }
      if (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'unverified') throw new AgentError('请选择实际判定。', 400);
      review.verdicts.push({ id: randomUUID(), checkId: check.id, checkVersion: check.version, versions, planVersion, materials,
        verdict, evidence, method, evidenceResultId, location, actor, at, carriedFrom });
    }
  } else if (input.action === 'adopt' || input.action === 'adopt-group') {
    const ids = input.action === 'adopt-group' ? input.versionIds : [input.versionId];
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw new AgentError('请选择明确的成果版本。', 400);
    const selected = ids.map(id => review.versions.find(row => row.id === id));
    if (selected.some(row => !row) || input.action === 'adopt' && selected[0]?.itemId !== target?.id)
      throw new AgentError('请选定此交付项的指定版本。', 404);
    const candidates = new Map(selected.map(row => [row!.itemId, row!]));
    if (candidates.size !== selected.length || ![...candidates.keys()].every(id => review.items.some(row => row.id === id && !row.retired)))
      throw new AgentError('每项交付只能明确使用一个有效版本。', 409);
    const purpose = workRecordText(input.purpose, '采用用途和范围', 1600, true);
    const basis = workRecordText(input.basis, '采用依据', 1600, true);
    const exception = workRecordText(input.exception ?? '', '明确接受的例外', 1600);
    const currentCombination = (ids: string[]) => ids.map(id => candidates.get(id)?.id || review.adoptions.filter(row => row.itemId === id).at(-1)?.versionId || '');
    const readyTogether = review.items.filter(row => candidates.has(row.id) && row.bundle).every(row =>
      review.items.filter(other => !other.retired && other.bundle === row.bundle).every(other => review.versions.some(version => version.itemId === other.id && !version.staged)));
    const missing = review.checks.filter(row => row.required && row.itemIds.some(id => candidates.has(id)) &&
      currentDeliveryVerdict(review, row, currentCombination(row.itemIds), planVersion, materials)?.verdict !== 'pass');
    const staged = [...candidates.values()].some(row => row.staged);
    if ((!readyTogether || staged || missing.length) && !exception)
      throw new AgentError('此范围仍需核对：' + [!readyTogether && '成套成果未交齐', staged && '阶段候选', ...missing.map(row => row.name)].filter(Boolean).join('、'), 409);
    for (const [itemId, version] of candidates) {
      const latest = review.adoptions.filter(row => row.itemId === itemId).at(-1);
      review.adoptions.push({ id: randomUUID(), itemId, versionId: version.id, purpose, basis, exception,
        at, actor: 'user', replaces: latest?.id });
    }
  } else {
    throw new AgentError('请选择成果操作。', 400);
  }
  review.revision++;
  review.requests.push({ id: requestId, fingerprint });
  (data.reviews ??= {})[item.id] = review;
  return review;
}
