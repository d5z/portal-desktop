import { translator } from '../../shared/i18n';

export const messages = {
  research: { en: 'Parallel research and synthesis', zh: '并行调研与汇总' },
  needs: { en: 'Research user needs', zh: '调研用户需求' },
  researcher: { en: 'User researcher', zh: '用户研究员' },
  needsOutput: {
    en: 'List user goals, pain points and their frequency using the available feedback.',
    zh: '根据已有反馈整理用户目标、痛点及出现频率。',
  },
  needsCheck: {
    en: 'Each finding cites its source and distinguishes observation from inference.',
    zh: '每项发现都注明来源，并区分观察结果与推断。',
  },
  options: { en: 'Research existing approaches', zh: '调研现有方案' },
  analyst: { en: 'Analyst', zh: '分析师' },
  optionsOutput: {
    en: 'Compare how existing approaches work, where they fit and what they cost.',
    zh: '对比现有方案的实现方式、适用场景和成本。',
  },
  optionsCheck: {
    en: 'Each option includes evidence and known limitations.',
    zh: '每个方案都列出依据和已知局限。',
  },
  findings: { en: 'Synthesize findings', zh: '汇总调研结论' },
  editor: { en: 'Research lead', zh: '调研负责人' },
  findingsOutput: {
    en: 'Match the options to the user needs and recommend a next step.',
    zh: '将现有方案与用户需求逐项对照，给出下一步建议。',
  },
  findingsCheck: {
    en: 'The recommendation accounts for both reports and identifies gaps in the evidence.',
    zh: '建议引用两份调研结果，并说明哪些问题还缺少证据。',
  },
  development: { en: 'Build, review and deliver', zh: '开发、独立评审与交付' },
  implement: { en: 'Implement and test the change', zh: '实现需求并补充测试' },
  developer: { en: 'Developer', zh: '开发者' },
  implementOutput: {
    en: 'Implement the requested behavior and provide tests, commands and results.',
    zh: '实现需求，提供相关测试、验证命令和结果。',
  },
  implementCheck: {
    en: 'Tests cover the expected behavior and relevant edge cases.',
    zh: '测试覆盖预期行为和相关边界条件。',
  },
  review: { en: 'Independently review the change', zh: '独立评审实现与测试' },
  reviewer: { en: 'Independent reviewer', zh: '独立评审人' },
  reviewOutput: {
    en: 'Check the implementation against the requirements, reproduce issues and rank their impact.',
    zh: '逐项核对需求和实现，复现问题并按影响程度排序。',
  },
  reviewCheck: {
    en: 'The review lists evidence for each finding and identifies any blockers.',
    zh: '评审结论有可核对的依据，并明确是否存在阻塞项。',
  },
  deliver: { en: 'Resolve findings and prepare delivery', zh: '处理评审意见并整理交付' },
  owner: { en: 'Delivery lead', zh: '交付负责人' },
  deliverOutput: {
    en: 'Resolve review findings, rerun checks and package the deliverables with verification notes.',
    zh: '处理评审意见，重新验证，整理交付物和验证记录。',
  },
  deliverCheck: {
    en: 'All blockers are resolved and remaining risks are documented.',
    zh: '阻塞项全部解决，剩余风险已记录。',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.work-templates': typeof messages;
  }
}

export const t = translator(messages, 'renderer.work-templates');
