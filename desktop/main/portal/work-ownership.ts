import { createHash } from 'node:crypto';
import type { WorkProject } from '../../shared/types';
import type { WorkItem, WorkRecordAudit } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';
import { updateWorkRecord } from './work-records';

export function taskOwnership(items: WorkItem[], item: WorkItem, parentId: string, projectId: string, projects: WorkProject[]) {
  const byId = new Map(items.map(row => [row.id, row]));
  const parent = byId.get(parentId);
  if (parentId && (!parent || parent.archived)) throw new AgentError('请选择可用的上级任务。', 404);
  if (projectId && !projects.some(row => row.id === projectId)) throw new AgentError('项目不存在或不可访问。', 404);
  const children = new Map<string, WorkItem[]>();
  for (const row of items) {
    if (!row.parentId) continue;
    const group = children.get(row.parentId);
    if (group) group.push(row); else children.set(row.parentId, [row]);
  }
  const subtree = [item];
  const seen = new Set([item.id]);
  for (const node of subtree) {
    for (const child of children.get(node.id) || []) {
      if (seen.has(child.id)) throw new AgentError('旧父子链存在循环，请先核对原记录。', 409);
      seen.add(child.id);
      subtree.push(child);
    }
  }
  if (parent && seen.has(parent.id)) throw new AgentError('父任务不能指向自己或自己的子任务。', 409);
  const oldParent = byId.get(item.parentId);
  const effectiveProjectId = parent ? parent.projectId : projectId;
  const oldProject = projects.find(row => row.id === item.projectId);
  const nextProject = projects.find(row => row.id === effectiveProjectId);
  if (nextProject?.archived && nextProject.id !== oldProject?.id) throw new AgentError('请先恢复目标项目。', 409);
  const moving = item.projectId !== effectiveProjectId;
  const protectedRules = subtree.flatMap(row => moving ? ([
    ['自动唤醒', row.wakeup?.status], ['审核接力', row.handoff?.status],
  ] as const).filter(([, state]) => ['armed', 'paused', 'starting'].includes(state || ''))
    .map(([label]) => `${row.title} · ${label}`) : []);
  const parentRules = [...new Set([oldParent, parent])].filter(row => row?.wakeup?.kind === 'children_done' && row.id !== item.id);
  const token = createHash('sha256').update(JSON.stringify([parentId, effectiveProjectId, ...subtree.map(row => [
    row.id, row.parentId, row.projectId, row.runIds, row.wakeup, row.handoff,
  ]), ...parentRules.map(row => [row?.id, row?.wakeup]), [oldProject?.id, oldProject?.directory, oldProject?.sharedRules, oldProject?.materials],
  [nextProject?.id, nextProject?.directory, nextProject?.sharedRules, nextProject?.materials]])).digest('hex');
  return { subtree, children, parent, oldParent, effectiveProjectId, oldProject, nextProject, moving, protectedRules, token };
}

export function freezeChildRule(item: WorkItem | undefined, items: WorkItem[]) {
  if (item?.wakeup?.kind === 'children_done' && !item.wakeup.childIds &&
    ['armed', 'paused', 'starting'].includes(item.wakeup.status)) item.wakeup.childIds = items.filter(row => row.parentId === item.id).map(row => row.id);
}

export function applyTaskOwnership(items: WorkItem[], item: WorkItem, plan: ReturnType<typeof taskOwnership>, actor: WorkRecordAudit['actor']) {
  if (item.parentId !== (plan.parent?.id || '')) {
    freezeChildRule(plan.oldParent, items);
    freezeChildRule(plan.parent, items);
  }
  updateWorkRecord(item, { parentId: plan.parent?.id || '', projectId: plan.effectiveProjectId }, undefined, actor);
  item.updatedAt = Date.now();
  for (const row of plan.subtree.slice(1)) row.projectId = plan.effectiveProjectId;
}
