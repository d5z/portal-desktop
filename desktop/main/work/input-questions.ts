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
    const choices = textInputQuestions(payload);
    if (choices.length) return choices;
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
    const embedded = !options.length && textInputQuestions(prompt)[0];
    if (embedded) {
      questions.push({ ...embedded, ...(multiSelect && { multiSelect: true }) });
      continue;
    }
    questions.push({
      prompt: prompt.trim(),
      options,
      ...(descriptions.some(Boolean) && { descriptions }),
      ...(multiSelect && { multiSelect: true }),
    });
  }
  return questions;
}

// i18n-data: Explicit requests to choose from a list in an executor's final text.
const asksForChoice =
  /[?？](?:\s*[（(]可多选[)）])?$|(?:请[^。！!]{0,30}选|选项|\b(?:choose|select|pick|options)\b)[^。！!]*[：:]$/i;
// i18n-data: An unmarked report may also contain a question heading followed by a list of findings.
const choiceIntent =
  /请[^。！!]{0,30}选|哪(?:种|个|项|一|套|份|款)|(?:要|选|希望|保留|包含|附上|需要|使用)[^。！!]{0,15}哪(?:些|几)|怎么选|(?:你|您)希望我怎么|\b(?:which|choose|select|pick|prefer)\b/i;
// i18n-data: The user may select several entries only when the prompt says so.
const multipleChoices =
  /(?<!不)可多选|\b(?:select all that apply|multiple (?:choices|selections) allowed)\b/i;
const choiceLine = /^(?:([a-h1-8])[.、:：)）．]\s*|([-*+•])\s+)(.+)$/i;

/** A plain-text reply is a choice only when a prompt introduces one complete, flat list. */
export function textInputQuestions(
  summary: string,
  requireChoiceIntent = false,
): WorkInputQuestion[] {
  if (summary.length > 4096 || /```|~~~|^(?: {4}|\t)/m.test(summary)) return [];
  const lines = summary
    .trimEnd()
    .replace(/\n[ \t]*`?WORK_NEEDS_INPUT`?$/, '')
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^>\s*/, '')
        .replace(/^#{1,6}\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .trim(),
    )
    .filter(Boolean);
  const start = lines.findIndex((line) => choiceLine.test(line));
  if (start < 1 || lines.length - start < 2 || lines.length - start > 8) return [];
  const prompt = lines.slice(0, start).join('\n');
  const lead = lines[start - 1];
  if (
    prompt.length > 1000 ||
    !asksForChoice.test(lead) ||
    (requireChoiceIntent && !choiceIntent.test(lead))
  )
    return [];
  const options: string[] = [];
  const descriptions: string[] = [];
  const [first] = lines[start].toUpperCase();
  for (const line of lines.slice(start)) {
    const match = choiceLine.exec(line);
    if (!match) return [];
    const [, index, bullet, text] = match;
    if (
      bullet
        ? bullet !== first
        : !['A', '1'].includes(first) ||
          index.toUpperCase().charCodeAt(0) !== first.charCodeAt(0) + options.length
    )
      return [];
    const detail = /^(.*?)(?:：|:\s+|\s+[—–-]\s+)(.+)$/.exec(text);
    options.push((detail?.[1] ?? text).trim());
    descriptions.push(detail?.[2].trim() ?? '');
  }
  if (!validOptions(options) || descriptions.some((value) => value.length > 1000)) return [];
  return [
    {
      prompt,
      options,
      ...(descriptions.some(Boolean) && { descriptions }),
      ...(multipleChoices.test(lead) && { multiSelect: true }),
    },
  ];
}
