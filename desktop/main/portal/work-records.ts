import { randomUUID } from 'node:crypto';
import { normalizeTownDisplay, validTownIdentity } from '../../shared/town-identity';
import type { WorkChatSource, WorkDecision, WorkProjectMaterial, WorkRecordAudit, WorkResponsibility } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';

export function isWorkDate(day: unknown): day is string {
  return day === '' || (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day);
}

export function workRecordText(value: unknown, label: string, limit: number, required = false) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > limit || required && !value.trim())
    throw new AgentError(`请填写有效的${label}，最多 ${limit} 个 UTF-8 字节。`, 400);
  return value.trim();
}

export function workRecordAssignee(value: unknown): WorkResponsibility | undefined {
  if (value === null) return undefined;
  const person = value as { role?: string; townId?: string; display?: string } | undefined;
  if ((person?.role === 'self' || person?.role === 'being') && person.townId === undefined) return { role: person.role };
  if (!person || typeof person.townId !== 'string' || !validTownIdentity(person.townId) || !person.townId.startsWith('t_') || person.role !== undefined)
    throw new AgentError('请选择有效的负责人。', 400);
  return { townId: person.townId, display: normalizeTownDisplay(person.display) || undefined };
}

export function updateWorkRecord<T extends { recordHistory?: WorkRecordAudit[] }>(
  record: T, fields: Partial<T>, expected: unknown, actor: WorkRecordAudit['actor'],
) {
  if (expected !== undefined) {
    if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) throw new AgentError('请提交编辑前的字段值。', 400);
    for (const [field, value] of Object.entries(expected)) {
      if (!Object.hasOwn(fields, field)) throw new AgentError('只能比较本次修改的字段。', 400);
      if (JSON.stringify(record[field as keyof T] ?? null) !== JSON.stringify(value))
        throw new AgentError(`这项属性已经变化，请核对当前值后重试（${field}）。`, 409);
    }
  }
  for (const [field, value] of Object.entries(fields)) {
    const before = record[field as keyof T] ?? null;
    if (JSON.stringify(before) !== JSON.stringify(value ?? null))
      (record.recordHistory ??= []).push({ field, before, after: value ?? null, at: Date.now(), actor });
  }
  Object.assign(record, fields);
}

export function changeWorkMaterials(materials: WorkProjectMaterial[], input: { id: string } | WorkProjectMaterial, replace?: boolean, expectedAt?: number) {
  if (expectedAt !== undefined && !materials.some(row => row.id === input.id && row.at === expectedAt))
    throw new AgentError('此资料已变化，请核对当前版本。', 409);
  if (!('source' in input)) return materials.filter(row => row.id !== input.id);
  if (!replace) return [...materials, input];
  if (!materials.some(row => row.id === input.id)) throw new AgentError('原资料已移除，请重新查看。', 409);
  return materials.map(row => row.id === input.id ? input : row);
}

export function recordWorkDecision(decisions: WorkDecision[], input: Record<string, unknown>, actor: WorkDecision['actor']) {
  const text = workRecordText(input?.text, '已确认决定', 4000, true);
  const revises = input.revises;
  if (revises !== undefined && (typeof revises !== 'string' || !decisions.some(row => row.id === revises) || decisions.some(row => row.revises === revises)))
    throw new AgentError('原决定已变化，请打开当前的决定。', 409);
  const basis = input.basis === undefined && !revises ? undefined : workRecordText(input.basis, '决定依据', 4000, Boolean(revises));
  const source = input.source ? workRecordText(input.source, '决定来源', 5000, true) : undefined;
  if (source) {
    const url = URL.parse(source);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw new AgentError('决定来源需要有效的 HTTP 或 HTTPS 链接。', 400);
  }
  return [...decisions, { id: randomUUID(), text, basis, source, revises, at: Date.now(), actor }];
}

export function rememberWorkChatSource(record: { chatSources?: WorkChatSource[] }, source?: WorkChatSource) {
  if (source && !record.chatSources?.some(row => row.seq === source.seq && row.sceneId === source.sceneId))
    (record.chatSources ??= []).push(source);
}
