import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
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
