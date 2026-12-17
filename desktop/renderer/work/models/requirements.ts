import { marked } from 'marked';
import type { WorkPlanFields } from '../../../shared/work/domain';

export function hasWorkRequirements(plan: WorkPlanFields) {
  return !!(
    plan.role?.trim() ||
    plan.goal?.trim() ||
    plan.specification?.trim() ||
    plan.confirmedExcerpt?.text.trim() ||
    plan.acceptanceCriteria?.length
  );
}

const normalize = (text?: string) => text?.replace(/\r\n?/g, '\n').trim() || '';

export function workRequirementReading(plan: WorkPlanFields, description: string) {
  const sources: string[] = [];
  const paragraphs = new Set<string>();
  function read(value?: string) {
    const text = normalize(value);
    if (!text || sources.includes(text)) return '';
    const blocks = marked.lexer(text);
    sources.push(text);
    // Keep reference definitions and other syntax that the lexer does not round-trip.
    if (blocks.map((block) => block.raw).join('') !== text) return text;
    const visible = blocks.filter(
      (block) => block.type !== 'paragraph' || !paragraphs.has(JSON.stringify(block.tokens)),
    );
    for (const block of blocks)
      if (block.type === 'paragraph') paragraphs.add(JSON.stringify(block.tokens));
    return visible
      .map((block) => block.raw)
      .join('')
      .trim();
  }
  read(description);
  return {
    goal: read(plan.goal),
    requirements: read(plan.specification),
    excerpt: read(plan.confirmedExcerpt?.text),
  };
}
