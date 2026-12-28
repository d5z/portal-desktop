import type { WorkInputQuestion } from '../../shared/work/domain';

function validOptions(options: string[]) {
  return (
    options.length <= 8 &&
    options.every((value) => value && value.length <= 200 && !/[\r\n]/.test(value)) &&
    new Set(options).size === options.length
  );
}

/** Keep all questions together. An incomplete form can change the meaning of the response. */
export function toolInputQuestions(input?: string): WorkInputQuestion[] {
  if (!input || input.length > 64 * 1024) return [];
  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    if (/^\s*[[{]/.test(input)) return [];
    payload = input;
  }
  if (typeof payload === 'string') {
    const prompt = payload.trim();
    return prompt && prompt.length <= 1000 ? [{ prompt, options: [] }] : [];
  }
  if (payload?.isSecret || payload?.is_secret || payload?.IsSecret) return [];
  const rows = payload?.questions ?? payload?.Questions ?? [payload];
  if (!Array.isArray(rows) || !rows.length || rows.length > 8) return [];
  const questions: WorkInputQuestion[] = [];
  for (const row of rows) {
    if (!row || row.isSecret || row.IsSecret || row.is_secret) return [];
    const prompt = row.question ?? row.Question ?? row.prompt ?? row.message ?? row.title;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1000) return [];
    const choices = row.options ?? row.Options ?? row.choices ?? [];
    if (!Array.isArray(choices) || choices.length > 8) return [];
    if (
      row.descriptions &&
      (!Array.isArray(row.descriptions) || row.descriptions.length !== choices.length)
    )
      return [];
    const options: string[] = [];
    const descriptions: string[] = [];
    for (const [index, choice] of choices.entries()) {
      const label =
        typeof choice === 'string'
          ? choice
          : (choice?.label ?? choice?.Label ?? choice?.name ?? choice?.Name);
      const detail =
        choice?.description ??
        choice?.Description ??
        choice?.detail ??
        row.descriptions?.[index] ??
        '';
      if (typeof label !== 'string' || typeof detail !== 'string' || detail.length > 1000)
        return [];
      options.push(label.trim());
      descriptions.push(detail.trim());
    }
    if (!validOptions(options)) return [];
    const multiSelect =
      row.multiSelect ?? row.MultiSelect ?? row.multi_select ?? row.multiple ?? row.multi;
    if (multiSelect != null && typeof multiSelect !== 'boolean') return [];
    questions.push({
      prompt: prompt.trim(),
      options,
      ...(descriptions.some(Boolean) && { descriptions }),
      ...(multiSelect && { multiSelect: true }),
    });
  }
  return questions;
}
