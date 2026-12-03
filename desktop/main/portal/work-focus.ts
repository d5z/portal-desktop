import { workLifecycle } from '../../shared/work';
import { currentDeliveryVerdict, sameReviewVersions, workReviewMaterials, workReviewPlanVersion, type DeliveryContent, type WorkFocus } from '../../shared/work-review';
import type { WorkData } from './work-items';

function contentIdentity(content: DeliveryContent) {
  if (content.kind === 'text') return 'text:' + content.sha256;
  if (content.kind === 'file') return 'file:' + content.file.sha256;
  if (content.kind === 'link') return 'url:' + content.url;
  return content.taskId + ':' + content.versionId;
}

export function workFocus(data: WorkData, scenes: string[], at = Date.now()): WorkFocus {
  const questions: WorkFocus['questions'] = [];
  const changes: WorkFocus['changes'] = [];
  const items = new Map(data.items.filter(row => !row.archived).map(row => [row.id, row]));
  const watches = (data.focusWatches || []).flatMap(row => {
    const item = items.get(row.taskId);
    return item ? [{ ...row, title: item.title }] : [];
  });
  const seen = new Set<string>();
  for (const row of data.delegations || []) {
    const question = row.decision;
    const task = row.taskId && items.get(row.taskId);
    if (!question || question.superseded || question.answers.length || row.authorization.withdrawnAt ||
      !scenes.includes(row.source.sceneId) || row.taskId && (!task || workLifecycle(task) !== 'open') ||
      seen.has(question.id)) continue;
    seen.add(question.id);
    questions.push({ kind: 'decision', id: question.id, title: task ? task.title : row.step.outcome, text: question.question,
      reason: question.basis, at: row.next.at, taskId: row.taskId, delegationId: row.id, source: row.source,
      deferred: question.deferred && (!question.deferUntil || question.deferUntil > at), until: question.deferUntil });
  }
  for (const [id, review] of Object.entries(data.reviews || {})) {
    const task = items.get(id);
    if (!task || workLifecycle(task) !== 'open') continue;
    const plan = workReviewPlanVersion(task);
    const materials = workReviewMaterials(task);
    for (const check of review.checks) {
      const request = check.request;
      if (!request || request.planVersion !== plan || !sameReviewVersions(materials, request.materials) ||
        currentDeliveryVerdict(review, check, request.versions, plan, materials)) continue;
      questions.push({ kind: 'review', id: check.id, title: task.title, text: check.name, reason: check.criterion, at: request.at, taskId: task.id });
    }
    const watch = watches.find(row => row.taskId === id);
    if (!watch) continue;
    for (const item of review.items.filter(row => !row.retired && row.required)) {
      const versions = review.versions.filter(row => row.itemId === item.id && !row.staged);
      const version = versions.filter((row, index) => row.at > watch.at &&
        (index === 0 || contentIdentity(versions[index - 1].content) !== contentIdentity(row.content))).at(-1);
      if (!version || item.bundle && review.items.some(other => other.bundle === item.bundle && !other.retired &&
        !review.versions.some(version => version.itemId === other.id && !version.staged))) continue;
      const adoption = review.adoptions.filter(row => row.itemId === item.id).at(-1);
      const adopted = review.versions.find(row => row.id === adoption?.versionId);
      changes.push({ id: version.id, taskId: task.id, title: task.title,
        detail: item.name + ' v' + version.number + ' 已交回' + (adopted && adopted.id !== version.id ? ' · 当前仍采用 v' + adopted.number : ''),
        at: version.at, read: data.focusRead?.includes(version.id) === true });
    }
  }
  return { questions: questions.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)),
    changes: changes.sort((a, b) => b.at - a.at), watches: watches.sort((a, b) => b.at - a.at) };
}
