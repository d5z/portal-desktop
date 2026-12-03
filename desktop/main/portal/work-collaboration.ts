import { createHash } from 'node:crypto';
import type { WorkChatSource } from '../../shared/work';
import type { WorkCollaborationChange, WorkCollaborationEntry } from '../../shared/work-collaboration';
import { AgentError } from '../agent-bridge/types';
import { workRecordText } from './work-records';

export function collaborationId(source: WorkChatSource, type: string, slot: number = 1) {
  return createHash('sha256').update(JSON.stringify([source.sceneId, source.seq, type, slot])).digest('hex').slice(0, 32);
}

function planId(input: unknown, prefix: string) {
  if (typeof input !== 'string' || !input.startsWith(prefix) || !/^[a-zA-Z0-9_-]{1,180}$/.test(input))
    throw new AgentError('请选择实际的 Plan 记录。', 400);
  return input;
}

export function workCollaborationEntries(input: unknown, organizing: boolean): WorkCollaborationEntry[] {
  if (!Array.isArray(input) || !input.length || input.length > 30)
    throw new AgentError('请提交实际建议和对应的任务。', 400);
  return input.map((row, i) => {
    if (!row || !row.change || typeof row.change !== 'object')
      throw new AgentError('每一项都需要实际变更。', 400);
    const { kind } = row.change;
    const taskId = !organizing && kind === 'create-task' ? '' : planId(row.change.taskId, 'work_');
    let change: WorkCollaborationChange;
    if (!organizing && kind === 'create-task') {
      change = { kind, title: workRecordText(row.change.title, '任务名称', 500, true),
        description: workRecordText(row.change.description ?? '', '任务说明', 12000) };
    } else if (kind === 'tag') {
      change = { kind, taskId, name: workRecordText(row.change.name, '标签名称', 40, true) };
    } else if (kind === 'material') {
      change = { kind, taskId, title: workRecordText(row.change.title, '资料名称', 500, true),
        source: workRecordText(row.change.source, '资料来源', 5000, true) };
    } else if (!organizing && kind === 'goal' && typeof row.change.expectedLinked === 'boolean') {
      change = { kind, taskId, goalId: planId(row.change.goalId, 'goal_'), expectedLinked: row.change.expectedLinked };
    } else if (!organizing && kind === 'move') {
      const projectId = row.change.projectId === '' ? '' : planId(row.change.projectId, '');
      const parentId = row.change.parentId === '' ? '' : planId(row.change.parentId, 'work_');
      change = { kind, taskId, projectId, parentId, token: workRecordText(row.change.token, '移动预览', 200, true) };
    } else throw new AgentError('这项操作超出本次范围。', 403);
    const dependencies: unknown = row.requires ?? [];
    if (!Array.isArray(dependencies) || dependencies.some(index => !Number.isInteger(index) || index < 1 || index >= i + 1))
      throw new AgentError('依赖应指向本提案中更早的项目。', 400);
    return { id: String(i + 1), change, reason: workRecordText(row.reason, '建议理由', 1000, true),
      basis: workRecordText(row.basis, '实际依据', 1500, true),
      requires: [...new Set(dependencies.map(String))], status: 'suggested' };
  });
}

export function sameSuggestion(a: WorkCollaborationEntry, b: WorkCollaborationEntry) {
  const key = ({ change, basis }: WorkCollaborationEntry) => {
    switch (change.kind) {
      case 'create-task': return [change.kind, change.title.toLowerCase(), change.description, basis];
      case 'tag': return [change.kind, change.taskId, change.name.toLowerCase(), basis];
      case 'material': return [change.kind, change.taskId, change.source, basis];
      case 'goal': return [change.kind, change.taskId, change.goalId, basis];
      case 'move': return [change.kind, change.taskId, change.projectId, change.parentId, basis];
    }
  };
  return JSON.stringify(key(a)) === JSON.stringify(key(b));
}
