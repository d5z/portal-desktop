import { expect, it } from 'vitest';
import { textInputQuestions, toolInputQuestions } from '../../desktop/main/work/input-questions';

it('retains each question, option order, aligned descriptions and multi-select from headless tools', () => {
  const questions = [
    {
      header: 'Files',
      question: 'Which formats?',
      multiSelect: true,
      options: [{ label: ' PDF ', description: 'For print' }, { label: 'HTML' }],
    },
    { id: 'name', question: 'File name?', options: null },
    { title: 'Pick a language', options: ['中文', 'English'] },
  ];
  expect(toolInputQuestions(JSON.stringify({ questions }))).toEqual([
    {
      prompt: 'Which formats?',
      options: ['PDF', 'HTML'],
      descriptions: ['For print', ''],
      multiSelect: true,
    },
    { prompt: 'File name?', options: [] },
    { prompt: 'Pick a language', options: ['中文', 'English'] },
  ]);
});

it('recognizes both the tool payload and normalized form of an Antigravity question', () => {
  const form = {
    prompt: '哪种版式？',
    options: ['单栏', '双栏'],
    descriptions: ['', '用于桌面端'],
  };
  const raw = {
    Question: form.prompt,
    Options: [{ Label: '单栏' }, { Label: '双栏', Description: '用于桌面端' }],
  };
  expect(toolInputQuestions(JSON.stringify({ Questions: [raw] }))).toEqual([form]);
  expect(toolInputQuestions(JSON.stringify({ questions: [form] }))).toEqual([form]);
  expect(toolInputQuestions(JSON.stringify({ message: 'Where?' }))).toEqual([
    { prompt: 'Where?', options: [] },
  ]);
  expect(toolInputQuestions('Where?')).toEqual([{ prompt: 'Where?', options: [] }]);
});

it('never presents a partial, ambiguous or secret form as a valid choice', () => {
  const first = { question: 'Pick one', options: ['A', 'B'] };
  for (const options of [
    ['A', ' A '],
    ['A', 'two\nlines'],
    ['A', {}],
    ['A', 'x'.repeat(201)],
    Array.from({ length: 9 }, (_, i) => String(i)),
  ])
    expect(
      toolInputQuestions(JSON.stringify({ questions: [first, { question: 'Other?', options }] })),
    ).toEqual([]);
  expect(
    toolInputQuestions(
      JSON.stringify({ questions: [first, { question: 'Password?', isSecret: true }] }),
    ),
  ).toEqual([]);
  expect(toolInputQuestions(JSON.stringify({ questions: Array(9).fill(first) }))).toEqual([]);
  expect(toolInputQuestions('{"questions":')).toEqual([]);
});

it('recognizes complete labelled lists in text, including quoted Markdown and contextual lines', () => {
  const prompt = '要导出哪种格式？';
  const question = { prompt, options: ['PDF', 'HTML'] };
  expect(textInputQuestions(prompt + '\nA. PDF\nB. HTML\nWORK_NEEDS_INPUT')).toEqual([question]);
  expect(toolInputQuestions(JSON.stringify({ question: prompt + '\n1. PDF\n2. HTML' }))).toEqual([
    question,
  ]);
  expect(
    textInputQuestions('文档已排版。\n\n> **' + prompt + '**\n> - **PDF**：适合打印\n> - HTML'),
  ).toEqual([{ ...question, prompt: '文档已排版。\n' + prompt, descriptions: ['适合打印', ''] }]);
  expect(textInputQuestions('请选择格式（可多选）：\r\n1）PDF\r\n2）HTML')).toEqual([
    { ...question, prompt: '请选择格式（可多选）：', multiSelect: true },
  ]);
});

it('leaves reports, code samples, incomplete lists and ambiguous prose as plain text', () => {
  expect(textInputQuestions('为什么出错？\n- 未配置网关\n- 没有权限', true)).toEqual([]);
  expect(textInputQuestions('我做了哪些工作？\n- 添加了测试\n- 更新了文档', true)).toEqual([]);
  expect(textInputQuestions('保留哪些文件？ （可多选）\n- PDF\n- HTML', true)).toMatchObject([
    { options: ['PDF', 'HTML'], multiSelect: true },
  ]);
  expect(textInputQuestions('要导出哪种格式？\nA. PDF\nB. HTML', true)).toEqual([
    { prompt: '要导出哪种格式？', options: ['PDF', 'HTML'] },
  ]);
  for (const text of [
    '交付完成：\n- PDF\n- HTML',
    '选哪项？\nA. PDF',
    '选哪项？\nA. PDF\nC. HTML',
    'Which format?\n1. PDF\n2. HTML\nIt depends.',
    'Pick one:\n- PDF\n2. HTML',
    'Choose:\n  - PDF\n    - HTML',
    '```\nWhich format?\n1. PDF\n2. HTML\n```',
  ])
    expect(textInputQuestions(text)).toEqual([]);
});
