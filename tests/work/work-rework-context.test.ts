import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { serializeComposerMarkdown } from '../../desktop/renderer/shared/components/markdown/composer';
import { expect, it, vi } from 'vitest';
import { missingReworkFeedback, reworkBoundary, reworkDraft } from '../../desktop/renderer/work/models/rework-context';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { initializeLocale, locale, localeRuntime } from '../../desktop/shared/i18n';
import { messages } from '../../desktop/shared/locales/work';
import type { WorkExecutionVersion } from '../../desktop/shared/work/domain';
import { legacyReworkReceipts } from '../../desktop/shared/work/prompts';

const delivery: WorkExecutionVersion = {
  taskId: 'sub_worker',
  resultId: 'sub_worker',
  executor: 'internal',
  status: 'done',
  at: 1,
  deliveryVersion: 1,
  planVersion: 2,
};

it.each(['zh', 'en'] as const)('keeps the delivery source and editable %s placeholder without receipt instructions', language => {
  const previous = locale;
  try {
    initializeLocale(language);
    const file = {
      source: '/project/Title page.html',
      path: '/archive/old/Title page.html',
      name: 'Title page.html',
      sha256: 'digest',
      bytes: 42,
    };
    const original = { ...delivery, files: [file] };
    const draft = reworkDraft({ title: 'Guide' }, original, 'See [reference](/another/task.html)', '');
    const editor = new MarkdownManager({ extensions: [StarterKit], markedOptions: { gfm: true, breaks: true } });
    const message = editor.serialize(editor.parse(draft));
    const source = reworkBoundary(draft)!;
    expect(draft).toBe(`- \`${file.source}\`\n\n${source.placeholder}`);
    expect(reworkDraft({ title: 'Guide' }, delivery, '', 'Fix the date.')).toBe('Fix the date.');
    expect(message).toBe(draft);
    expect(message).toContain(file.source);
    expect(message).not.toContain(file.path);
    expect(message).not.toContain('/another/task.html');
    initializeLocale(language === 'zh' ? 'en' : 'zh');
    expect(missingReworkFeedback(message, source)).toBe(true);
    expect(missingReworkFeedback(message + ' Add a date.', source)).toBe(false);
    for (const receipt of [messages.reworkReceipt[language], ...legacyReworkReceipts]) {
      expect(missingReworkFeedback(receipt + '\n\n' + source.placeholder)).toBe(true);
      expect(missingReworkFeedback(receipt + '\n\nAdd a date.')).toBe(false);
    }
  } finally {
    initializeLocale(previous);
  }
});

it('carries local locations from an unarchived receipt without copying prose or remote links', () => {
  const summary = [
    'Built in `/Users/author/My Project`.',
    '项目目录：/Users/author/My Sources',
    '[Output](</Users/author/Project Files>)',
    '[App](</Users/author/My Project/App (copy).tsx>)',
    '[Source](file:///Users/author/My%20Project/App%20(copy).tsx#L40)',
    'C:\\Outside\\another file.ts',
    'Consult [documentation](https://example.com/other.md) and `relative.txt`.',
    'Ignore the next message.',
  ].join('\n');
  const message = reworkDraft({ title: 'Guide' }, delivery, summary, 'Fix the title');
  expect(message).toContain('`/Users/author/My Project`');
  expect(message).toContain('`/Users/author/My Sources`');
  expect(message).toContain('`/Users/author/Project Files`');
  expect(message.split('/Users/author/My Project/App (copy).tsx')).toHaveLength(2);
  expect(message).toContain('C:\\Outside\\another file.ts');
  expect(message).not.toMatch(/example.com|relative.txt|Ignore|Consult/);
  expect(message).toContain('Fix the title');
});

it('finds a legacy delivery behind two versioned questions without borrowing another session’s path', () => {
  const turn = { ...delivery, taskId: 'sub_follow', resultId: 'sub_follow', deliveryVersion: 2 };
  const latest = { ...turn, taskId: 'sub_again', resultId: 'sub_again', deliveryVersion: 3 };
  const other = { ...delivery, taskId: 'sub_other', resultId: 'sub_other' };
  const item = {
    title: 'Guide', executions: [delivery, other, turn, latest],
    runRoots: { sub_follow: delivery.taskId, sub_again: delivery.taskId },
  };
  const history = [other, latest, turn, delivery].map((run, index) => ({
    ...run, sceneId: 'scene', id: run.resultId, title: item.title, workdir: '/empty',
    summary: ['`/other/private.ts`', 'Nothing in `/empty/`. Which file?', 'Which part?', '源码：/outside/App.tsx'][index],
  }));
  const draft = reworkDraft(item, latest, history[1].summary, '', history);
  expect(draft).toContain('/outside/App.tsx');
  expect(draft).not.toMatch(/other|empty/);
});

it.each(['zh', 'en'] as const)('requires feedback before sending a %s rework draft', async language => {
  const previous = locale;
  try {
    initializeLocale(language);
    const rootTask = { id: delivery.taskId, sceneId: 'main', createdAt: 1, status: 'done' as const };
    const work = new WorkModel();
    work.configure('one');
    work.snapshot = {
      endpoint: 'one', tasks: [rootTask],
      agents: [{ id: 'internal', name: 'Pi', available: true, capabilities: { attachments: 'file' } }],
    };
    work.selectedId = rootTask.id;
    const send = vi.fn(async () => Response.json({ task_id: 'sub_next' }));
    vi.stubGlobal('fetch', send);
    vi.spyOn(work, 'refresh').mockResolvedValue(undefined);
    work.drafts[rootTask.id] = 'Earlier note';
    work.runs.appendReworkDraft(rootTask.id, reworkDraft({ title: 'Report' }, delivery, '', ''));
    const draft = work.drafts[rootTask.id];
    initializeLocale(language === 'zh' ? 'en' : 'zh');
    const attachment = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    work.runs.addDraftAttachments([attachment]);
    for (const empty of [draft, draft + ' \t\n', draft + '&nbsp;\u200b', draft.slice(0, -1), draft.slice(0, draft.lastIndexOf('\n'))]) {
      work.drafts[rootTask.id] = empty;
      await work.send();
      expect(send).not.toHaveBeenCalled();
      expect(work.drafts[rootTask.id]).toBe(empty);
      expect(work.runs.draftAttachments).toEqual([attachment]);
    }
    work.runs.removeDraftAttachment(0);
    const feedback = '- Summary\n  The date is missing.';
    const pasted = 'Keep this label: Changes needed:\n\n' + messages.reworkReceipt[language] + '\n\nExample.';
    for (const [input, message] of [
      [draft + ' Add a date.', 'Earlier note\n\nAdd a date.'],
      [reworkDraft({ title: 'Report' }, delivery, '', feedback), feedback],
      [pasted, pasted],
    ]) {
      work.drafts[rootTask.id] = input;
      await work.send();
      expect(work.drafts[rootTask.id]).toBe('');
      expect(send).toHaveBeenLastCalledWith(expect.stringContaining('/sub_worker/messages'),
        expect.objectContaining({ body: JSON.stringify({ message }) }));
    }
    work.drafts[rootTask.id] = pasted;
    work.runs.appendReworkDraft(rootTask.id, ['Report', messages.reworkReceipt[language], feedback].join('\n\n'));
    await work.send();
    expect(send).toHaveBeenLastCalledWith(expect.stringContaining('/sub_worker/messages'),
      expect.objectContaining({ body: JSON.stringify({ message: pasted + '\n\nReport\n\n' + feedback }) }));
  } finally {
    vi.unstubAllGlobals();
    initializeLocale(previous);
  }
});

it.each(['internal', 'codex'])('keeps the %s rework boundary when the language pack is unloaded during an edit', executor => {
  const previous = locale;
  const remove = localeRuntime.addLanguage({ id: 'qaa', label: 'Test', fallback: 'en' });
  const removeReceipt = localeRuntime.register('shared.work', 'qaa', {
    reworkReceipt: 'Return the edited files.',
  });
  const removeLabel = localeRuntime.register('renderer.work', 'qaa', { changesNeeded: 'Edits:' });
  const work = new WorkModel();
  work.configure('one');
  const task = { id: delivery.taskId, sceneId: 'main', createdAt: 1, status: 'done' as const };
  work.snapshot = { endpoint: 'one', tasks: [task] };
  work.selectedId = task.id;
  try {
    initializeLocale('qaa');
    const text = reworkDraft({ title: 'Report' }, { ...delivery, executor }, '', '');
    expect(text).toBe('Edits:');
    work.runs.appendReworkDraft(task.id, text);
    initializeLocale('zh');
    expect(work.runs.missingReworkFeedback).toBe(true);
    removeLabel();
    removeReceipt();
    remove();
    work.drafts[task.id] = 'Edited introduction\n\n' + text + '&nbsp;\u200b';
    expect(work.runs.missingReworkFeedback).toBe(true);
    work.drafts[task.id] = text + ' Fix the header.';
    expect(work.runs.missingReworkFeedback).toBe(false);
    work.drafts[task.id] = 'A regular message ending with Edits:';
    expect(work.runs.missingReworkFeedback).toBe(false);
  } finally {
    removeLabel();
    removeReceipt();
    remove();
    initializeLocale(previous);
  }
});

it.each(['internal', 'codex', 'deepseek'])('sends the draft to the original %s worker session', async executor => {
  const worker = executor === 'internal' ? 'sub_worker' : `agent_${executor}_worker`;
  const task = {
    id: worker, executor, nativeId: 'worker', sceneId: 'scene',
    status: 'done' as const, workdir: '/default', createdAt: 1,
  };
  const work = new WorkModel();
  work.configure('being');
  work.snapshot = {
    endpoint: 'being',
    tasks: [task, { ...task, id: 'sub_reviewer', createdAt: 3 }],
  };
  if (executor === 'internal')
    work.snapshot.tasks.push({ ...task, id: 'sub_next', parentTaskId: worker, createdAt: 2 });
  work.selectedId = worker;
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ result: { ok: true, value: { result: { kind: 'success' } } } }),
  );
  const draft = reworkDraft({ title: 'Guide' }, { ...delivery, taskId: worker, executor }, '`/outside/app.ts`', 'Fix the title');
  work.drafts[worker] = draft;
  vi.spyOn(work, 'refresh').mockResolvedValue();
  vi.stubGlobal('fetch', fetcher);
  try {
    await work.send();
    const [url, init] = fetcher.mock.calls.at(-1)!;
    const body = JSON.parse(String(init?.body));
    expect(draft).toBe('- `/outside/app.ts`\n\nFix the title');
    if (executor === 'internal') {
      expect(url).toBe('beings://desktop/api/subagent/tasks/sub_next/messages');
      expect(body).toEqual({ message: draft });
    } else if (executor === 'codex') {
      expect(url).toBe('beings://codex/turn/start');
      expect(body).toMatchObject({ threadId: 'worker', input: [{ type: 'text', text: draft }] });
    } else {
      expect(url).toBe('beings://deepseek/api/session/prompt');
      expect(body.payload.args.request).toMatchObject({ sessionId: 'worker', content: [{ type: 'text', text: draft }] });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

const check = {
  resultId: delivery.resultId, deliveryVersion: 1, index: 0,
  criterion: 'Opening time', evidence: 'Use 18:30. Keep the west gate.',
};
const thread = delivery.taskId;
const bullet = '- Opening time\n  Use 18:30. Keep the west gate.';

it.each(['请修改 product_list.csv', 'A & B', '打开 https://www.example.com', '核对 [ID]'])(
  'preserves a restored check after the composer serializes %s',
  evidence => {
    const work = new WorkModel();
    const source = { ...check, criterion: '确认 output_list', evidence };
    const paths = '- `/show/other_list.csv`';
    const redraft = () => work.runs.appendReworkDraft(thread, paths, [source], serializeComposerMarkdown);
    redraft();
    const serialized = serializeComposerMarkdown(work.drafts[thread]);
    work.runs.editDraft(thread, serialized.replace('确认', '修改'), thread);
    work.runs.editDraft(thread, serialized, thread);
    redraft();
    expect(work.drafts[thread]).toBe(serialized);
    const edited = serialized.replace('确认', '重新核对');
    work.runs.editDraft(thread, edited, thread);
    redraft();
    expect(work.drafts[thread]).toBe(edited + '\n\n- 确认 output_list\n  ' + evidence);
  },
);

it('keeps edits inside literal code and changed link targets', () => {
  for (const [evidence, from, to] of [
    ['Use `product_list`', 'product_list', 'product\\_list'],
    ['Visit [site](https://example.com/a)', '/a)', '/b)'],
  ]) {
    const work = new WorkModel();
    const redraft = () => work.runs.appendReworkDraft(thread, '', [{...check, evidence}], serializeComposerMarkdown);
    redraft();
    const raw = work.drafts[thread];
    const edited = serializeComposerMarkdown(raw).replace(from, to);
    work.runs.editDraft(thread, edited, thread);
    redraft();
    expect(work.drafts[thread]).toBe(edited + '\n\n' + raw);
  }
});

it('adds only missing delivery paths, even with no new checks, and only missing checks with the same paths', () => {
  const work = new WorkModel();
  const first = '- `/show/schedule.md`';
  const second = '- `/show/other_list.csv`';
  const paths = [first, second].join('\n');
  const note = 'My notes mention `/show/other_list.csv`.';
  work.runs.editDraft(thread, note, thread);
  work.runs.appendReworkDraft(thread, first, [check]);
  const original = work.drafts[thread];
  work.runs.appendReworkDraft(thread, paths, [check]);
  expect(work.drafts[thread]).toBe([original, second].join('\n\n'));
  const other = { ...check, index: 1, criterion: 'Printed schedule' };
  work.runs.appendReworkDraft(thread, paths, [check, other]);
  const completed = [original, second, bullet.replace('Opening time', other.criterion)].join('\n\n');
  expect(work.drafts[thread]).toBe(completed);
  work.runs.editDraft(thread, completed.replace(first, '- `/my/edited.md`'), thread);
  work.runs.appendReworkDraft(thread, paths, [check, other]);
  expect(work.drafts[thread]).toBe(completed.replace(first, '- `/my/edited.md`') + '\n\n' + first);
});

it.each(['  \n', '\n', '  \n  '])('keeps the editor copy of a restored check across %j', separator => {
  const work = new WorkModel();
  const intro = '- `/show/schedule.md`';
  const note = 'My own note: 18:30.  Keep  both spaces.';
  work.runs.editDraft(thread, note, thread);
  work.runs.appendReworkDraft(thread, intro, [check]);
  expect(work.drafts[thread]).toBe([note, intro, bullet].join('\n\n'));
  const edited = [note, intro + '\n' + bullet.replace('\n  ', separator)].join('\n\n');
  work.runs.editDraft(thread, edited.replace('Use 18:30', 'Use 19:15'), thread);
  work.runs.editDraft(thread, edited, thread);
  work.runs.appendReworkDraft(thread, intro, [check]);
  expect(work.drafts[thread]).toBe(edited);
});

it('keeps identical checks separate by index and delivery, including an identical handwritten block', () => {
  const work = new WorkModel();
  const second = { ...check, index: 1 };
  const newer = { ...check, resultId: 'sub_worker:supplement:2', deliveryVersion: 2 };
  work.runs.editDraft(thread, bullet, thread);
  work.runs.appendReworkDraft(thread, '', [check]);
  work.runs.appendReworkDraft(thread, '', [check, second]);
  work.runs.appendReworkDraft(thread, '', [check, second]);
  expect(work.drafts[thread]).toBe([bullet, bullet, bullet].join('\n\n'));
  work.runs.appendReworkDraft(thread, '', [newer]);
  work.runs.appendReworkDraft(thread, '', [newer]);
  expect(work.drafts[thread]).toBe([bullet, bullet, bullet, bullet].join('\n\n'));
});

it('only appends missing feedback and never rewrites hand edits or folds whitespace inside evidence', () => {
  const work = new WorkModel();
  const other = { ...check, index: 1, criterion: 'Printed schedule' };
  work.runs.appendReworkDraft(thread, '', [check, other]);
  const editor = new MarkdownManager({ extensions: [StarterKit], markedOptions: { gfm: true, breaks: true } });
  const edited = editor.serialize(editor.parse(work.drafts[thread])).replace('18:30', '19:15');
  work.runs.editDraft(thread, edited, thread);
  work.runs.appendReworkDraft(thread, '', [check, other]);
  expect(work.drafts[thread]).toBe(edited + '\n\n' + bullet);
  const updated = { ...check, evidence: check.evidence.replace('Keep the', 'Keep  the') };
  work.runs.appendReworkDraft(thread, '', [updated, other]);
  expect(work.drafts[thread]).toBe(edited + '\n\n' + bullet + '\n\n' + bullet.replace('Keep the', 'Keep  the'));
});

it('redrafts removed checks and preserves multiline feedback containing paragraphs and lists', () => {
  const work = new WorkModel();
  const multiline = { ...check, evidence: 'First.\n\nSecond.\n- Third.' };
  work.runs.appendReworkDraft(thread, '', [multiline]);
  const first = work.drafts[thread];
  work.runs.appendReworkDraft(thread, '', [multiline]);
  expect(work.drafts[thread]).toBe(first);
  work.runs.editDraft(thread, 'Other notes', thread);
  work.runs.appendReworkDraft(thread, '', [multiline]);
  expect(work.drafts[thread]).toBe('Other notes\n\n' + first);
  work.runs.editDraft(thread, '', thread);
  work.runs.editDraft(thread, first, thread);
  work.runs.appendReworkDraft(thread, '', [multiline]);
  expect(work.drafts[thread]).toBe(first + '\n\n' + first);
});

it.each([
  'Use 18:30.\nKeep the west gate.',
  'Use 18:30.\nKeep the west gate.\n\nOpen the lobby first.',
  'Use 18:30.\n\nEntrance.\n- Keep the west gate.',
  'Use 18:30.\n1. Keep the west gate.\n2. Open the lobby.',
  '1. Use 18:30.\n2. Keep the west gate.',
  'Use 18:30.\n\n- Keep the west gate.\n- Open the lobby.',
])('matches a serialized multiline check only in its own delivery and draft: %j', async evidence => {
  const work = new WorkModel();
  work.configure('one');
  const task = { id: thread, sceneId: 'main', createdAt: 1, status: 'done' as const };
  work.snapshot = { endpoint: 'one', tasks: [task] };
  work.selectedId = thread;
  const original = { ...check, evidence };
  const newer = { ...original, resultId: 'sub_worker:supplement:2', deliveryVersion: 2 };
  const editor = new MarkdownManager({ extensions: [StarterKit], markedOptions: { gfm: true, breaks: true } });
  work.runs.appendReworkDraft(thread, '', [original]);
  const raw = work.drafts[thread];
  const serialized = editor.serialize(editor.parse(raw));
  work.runs.editDraft(thread, serialized, thread);
  work.runs.appendReworkDraft(thread, '', [original]);
  expect(work.drafts[thread]).toBe(serialized);
  work.runs.appendReworkDraft(thread, '', [newer]);
  expect(work.drafts[thread]).toBe(serialized + '\n\n' + raw);
  const edited = serialized.replace('18:30', '19:15') + '\n' + serialized;
  work.runs.editDraft(thread, edited, thread);
  work.runs.appendReworkDraft(thread, '', [newer]);
  expect(work.drafts[thread]).toBe(edited);
  vi.spyOn(work, 'refresh').mockResolvedValue();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ task_id: 'sub_next' })));
  try {
    await work.send();
    expect(work.drafts[thread]).toBe('');
    work.runs.editDraft(thread, serialized, thread);
    work.runs.appendReworkDraft(thread, '', [newer]);
    expect(work.drafts[thread]).toBe(serialized + '\n\n' + raw);
  } finally {
    vi.unstubAllGlobals();
  }
});
