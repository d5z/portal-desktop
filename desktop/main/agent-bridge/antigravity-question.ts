import type { NativeQuestion } from '../../shared/subagent/tasks';

type Field = {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: string[];
  enumNames?: string[];
  oneOf?: { const: string; title?: string; description?: string }[];
};

type Params = {
  mode?: string;
  message?: string;
  requestedSchema?: { properties?: Record<string, Field>; required?: string[] };
  toolCall?: { toolCallId: string; title?: string };
  options?: { optionId: string; name: string }[];
};

/** Translate only data fields that can round-trip through the Work answer control. */
export function antigravityQuestion(form: boolean, params: Params) {
  if (!form) {
    const call = params.toolCall;
    const choices = params.options;
    if (
      typeof call?.title !== 'string' ||
      !call.title.trim() ||
      !Array.isArray(choices) ||
      !choices.length ||
      choices.some(
        (c) =>
          typeof c?.optionId !== 'string' ||
          !c.optionId ||
          typeof c.name !== 'string' ||
          !c.name.trim(),
      )
    )
      return;
    const options = choices.map((c) => c.name.trim());
    if (new Set(options).size !== options.length) return;
    return {
      questions: [{ id: call.toolCallId, prompt: call.title, options, optionsOnly: true as const }],
      response: (answers: Map<string, string>) => ({
        outcome: {
          outcome: 'selected',
          optionId: choices[options.indexOf(answers.get(call.toolCallId)!)].optionId,
        },
      }),
    };
  }

  const fields = params.requestedSchema?.properties;
  const required = params.requestedSchema?.required ?? [];
  if (
    params.mode !== 'form' ||
    !fields ||
    !Array.isArray(required) ||
    required.some((key) => !Object.hasOwn(fields, key))
  )
    return;
  const questions = new Map<string, NativeQuestion>();
  const values = new Map<string, Map<string, string | boolean>>();
  const writeIns = new Map<string, 'other' | 'text'>();
  for (const [id, field] of Object.entries(fields)) {
    if (!id || !field || field.format || (field.type !== 'string' && field.type !== 'boolean'))
      return;
    const prompt = field.title || field.description || params.message || id;
    if (typeof prompt !== 'string' || !prompt.trim()) return;
    const options = new Map<string, string | boolean>();
    const descriptions: string[] = [];
    if (field.type === 'boolean') {
      options.set('true', true);
      options.set('false', false);
    } else if (field.oneOf || field.enum) {
      if (field.enum && !Array.isArray(field.enum)) return;
      const choices: Field['oneOf'] =
        field.oneOf ??
        field.enum?.map((value, i) => ({ const: value, title: field.enumNames?.[i] }));
      if (!Array.isArray(choices) || !choices.length) return;
      // agy pairs a choice with an optional text field. Some forms also require the
      // literal "other" in the main field when the user writes in a value.
      const other = id + '_other';
      const companion = fields[other];
      const listed = choices.some((choice) => choice?.const === 'other');
      if (
        companion?.type === 'string' &&
        !companion.enum &&
        !companion.oneOf &&
        !required.includes(other) &&
        (listed || !required.includes(id))
      )
        writeIns.set(id, listed ? 'other' : 'text');
      for (const choice of choices) {
        if (writeIns.has(id) && choice?.const === 'other') continue;
        const label = choice?.title || choice?.const;
        if (
          typeof choice?.const !== 'string' ||
          typeof label !== 'string' ||
          !label.trim() ||
          options.has(label.trim())
        )
          return;
        options.set(label.trim(), choice.const);
        descriptions.push(typeof choice.description === 'string' ? choice.description : '');
      }
    }
    questions.set(id, {
      id,
      prompt,
      options: [...options.keys()],
      ...(options.size && !writeIns.has(id) && { optionsOnly: true }),
      ...(descriptions.some(Boolean) && { descriptions }),
    });
    values.set(id, options);
  }
  for (const id of writeIns.keys()) questions.delete(id + '_other');
  return {
    questions: [...questions.values()],
    response(answers: Map<string, string>) {
      const content = new Map<string, string | boolean>();
      for (const [id, answer] of answers) {
        const value = values.get(id)?.get(answer);
        const writeIn = writeIns.get(id);
        if (value === undefined && writeIn) {
          if (writeIn === 'other') content.set(id, 'other');
          content.set(id + '_other', answer);
        } else content.set(id, value ?? answer);
      }
      return { action: 'accept', content: Object.fromEntries(content) };
    },
  };
}
