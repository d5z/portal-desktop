import { expect, it } from 'vitest';
import { toolInputQuestions } from '../../desktop/main/work/input-questions';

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

it.each([
  '要导出哪种格式？\nA. PDF\nB. HTML\nWORK_NEEDS_INPUT',
  '请选择格式（可多选）：\r\n1）PDF\r\n2）HTML',
  '文档已排版。\n\n> **要导出哪种格式？**\n> - **PDF**：适合打印\n> - HTML',
  '为什么出错？\n- 未配置网关\n- 没有权限',
])('does not infer tool options from the question text %j', (prompt) => {
  expect(toolInputQuestions(prompt)).toEqual([{ prompt, options: [] }]);
  expect(toolInputQuestions(JSON.stringify({ question: prompt }))).toEqual([
    { prompt, options: [] },
  ]);
});
