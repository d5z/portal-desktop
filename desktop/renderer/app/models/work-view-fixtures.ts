/**
 * Sample tasks for the Work board. They are shown, clearly labelled, when the task service cannot
 * be read at all, so the interface can be reviewed before the backend lands.
 *
 * Coverage: all seven states (排队中 is the unclaimed task), one open decision, one returned check (第 1 版) with the
 * re-submitted 第 2 版 waiting, one task whose checks all passed and only waits to be marked
 * finished, one task whose only round failed with nothing started since, one handoff (from you to a Being, who sent it
 * to an executor: owners are people and Beings, an executor only runs), one unclaimed task, a line of yours the Being has read, and seven updates that arrived while the
 * reader was away.
 *
 * And for 「规则与设置」: a top-level task its Being handed over for a last look (a conclusion, the evidence of each check,
 * two tasks below it that are done), a task whose dispatch waits for the reader's word (the three answers), a setting
 * the Being changed and one the reader changed, a keyword the Being added and one the reader removed, a rule in force
 * and a revoked one, and a directory the Being registered by itself. What the Being did there the reader has not seen yet.
 *
 * `workSampleCases` are other sets of the same tasks, for the preview: none at all, the same tasks with no goal over
 * them, and more of them under several goals.
 *
 * A task names its goal (`goalId`). The sample tasks were made in directories that give their tasks a goal, so each has
 * the goal of the directory it is in, as one made there would. The tasks of the two goals that only find something
 * out are in no directory, and name their goal themselves.
 */
import type { WorkProject } from '../../../shared/types';
import type { WorkBoardData, WorkBoardItem, WorkPerson, WorkRun } from './work-board';
import {
  workSettings, workThresholdOptions, workTouchKinds,
  type WorkCriterion, type WorkDecision, type WorkDeliveryFile, type WorkEvent, type WorkEventActor, type WorkEventType, type WorkExecutionVersion,
  type WorkGoal, type WorkGoalOwnerDraft, type WorkSettingsView, type WorkSource, type WorkVerdict,
} from './work-view';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const you: WorkEventActor = { kind: 'human', display: '你' };
const aqing: WorkEventActor = { kind: 'being', id: 't_sample_aqing', display: '阿青' };
const system = (display: string): WorkEventActor => ({ kind: 'system', display });

/** How many of the newest sample updates count as "arrived while you were away". */
export const workSampleAwayCount = 7;

export function workSample(now: number): WorkBoardData {
  const ago = (milliseconds: number) => now - milliseconds;
  const file = (path: string): WorkDeliveryFile => ({
    source: path, path, name: path.split('/').pop()!, sha256: 'sample', bytes: 2048,
  });
  const execution = (id: string, executor: string, at: number, version?: number, files?: string[]): WorkExecutionVersion => ({
    resultId: `result_${id}`, taskId: id, executor, at, status: version ? 'done' : 'failed',
    ...(version ? { deliveryVersion: version, files: files?.map(file) } : {}),
  });
  const criteria = (workId: string, at: number, ...texts: string[]): WorkCriterion[] =>
    texts.map((text, index) => ({ id: `${workId}_c${index + 1}`, text, addedAt: at, addedBy: '你' }));
  const task = (fields: Partial<WorkBoardItem> & Pick<WorkBoardItem, 'id' | 'title' | 'createdAt'>): WorkBoardItem => ({
    description: '', projectId: '', goalId: projects.find(project => project.id === fields.projectId)?.goalId || '',
    executor: '', priority: 'none', labels: [], dueDate: '', parentId: '',
    updatedAt: fields.createdAt, runIds: [], artifacts: [], notes: [], ...fields,
  });

  const goals: WorkGoal[] = [{
    id: 'goal_sample_site', title: '三月前把新版官网上线', outcome: '新访客能在首页看懂产品并完成注册。',
    acceptanceCriteria: ['首页、定价页、注册页全部换成新版'], status: 'active', version: 1,
    createdAt: ago(20 * day), updatedAt: ago(20 * day), owner: { kind: 'human', display: '你', since: ago(20 * day) },
    history: [{ title: '三月前把新版官网上线', outcome: '新访客能在首页看懂产品并完成注册。', acceptanceCriteria: ['首页、定价页、注册页全部换成新版'], owner: { kind: 'human', display: '你' }, version: 1, at: ago(20 * day) }],
  }];
  const projects: WorkProject[] = [
    { id: 'proj_sample_site', name: '官网改版', directory: '/Users/you/Projects/site', createdAt: ago(20 * day), goalId: 'goal_sample_site' },
    { id: 'proj_sample_billing', name: '结算服务', directory: '/Users/you/Projects/billing', createdAt: ago(40 * day) },
  ];
  const people: WorkPerson[] = [
    { kind: 'human', display: '你' },
    { kind: 'being', id: 't_sample_aqing', display: '阿青' },
    { kind: 'executor', id: 'codex', display: 'Codex' },
    { kind: 'executor', id: 'claude', display: 'Claude' },
    { kind: 'executor', id: 'deepseek', display: 'DeepSeek' },
    { kind: 'unclaimed', display: '待认领' },
  ];

  const tax = 'work_sample_tax', hero = 'work_sample_hero', csv = 'work_sample_csv', sms = 'work_sample_sms';
  const safari = 'work_sample_safari', feedback = 'work_sample_feedback', notes = 'work_sample_notes', dark = 'work_sample_dark';
  const mail = 'work_sample_mail', backup = 'work_sample_backup';
  const pricing = 'work_sample_pricing', pricingCopy = 'work_sample_pricing_copy', pricingPage = 'work_sample_pricing_page', publish = 'work_sample_publish';
  const pricingFiles = ['src/pages/pricing/index.tsx', 'src/pages/pricing/tiers.json', 'src/pages/pricing/pricing.module.scss'];
  /** What the executor reported when the backup round failed. It is the executor's wording, not the interface's. */
  const backupError = '连不上数据库：connect ETIMEDOUT 10.0.3.12:5432';

  const items: WorkBoardItem[] = [
    task({
      id: tax, title: '把结算页的税费算法换成新规则', createdAt: ago(2 * day), updatedAt: ago(40 * minute),
      projectId: 'proj_sample_billing', executor: 'codex',
      goal: '结算页按 3 月 1 日生效的新税率计算税费。', nonGoals: ['不改发票模板', '不动退款流程'],
      owner: { kind: 'human', display: '你', since: ago(2 * day), reason: '纯代码改动，规则文档已经给了，派给 Codex 做' },
      ownerHistory: [{ kind: 'human', display: '你', since: ago(2 * day), reason: '纯代码改动，规则文档已经给了，派给 Codex 做' }],
      waiting: { kind: 'human_decision', on: '你', detail: '旧订单要不要按新税率重算', since: ago(40 * minute) },
      criteria: criteria(tax, ago(2 * day), '新订单的税额与财务给的 20 个样例逐一相等', '税率改动不需要重新发版就能生效'),
      runIds: ['sub_sample_tax_1'],
    }),
    task({
      id: hero, title: '官网首页首屏改版', createdAt: ago(3 * day), updatedAt: ago(25 * minute),
      projectId: 'proj_sample_site', executor: 'claude',
      goal: '首屏一眼看懂产品是做什么的，主按钮带人去注册。', nonGoals: ['不改导航栏', '不换品牌色'],
      owner: { kind: 'human', display: '你', since: ago(3 * day), reason: '前端改版，设计稿已定，派给 Claude 做' },
      ownerHistory: [{ kind: 'human', display: '你', since: ago(3 * day), reason: '前端改版，设计稿已定，派给 Claude 做' }],
      criteria: criteria(hero, ago(3 * day),
        '首屏在 1440 和 390 两个宽度下都不出现横向滚动条', '首屏主按钮跳到 /signup', 'Lighthouse 性能分不低于 90'),
      runIds: ['sub_sample_hero_1', 'sub_sample_hero_2'],
      executions: [
        execution('sub_sample_hero_1', 'claude', ago(26 * hour), 1, ['src/pages/home/hero.tsx', 'src/pages/home/hero.module.scss', 'src/pages/home/cta.tsx']),
        execution('sub_sample_hero_2', 'claude', ago(25 * minute), 2, ['src/pages/home/cta.tsx', 'src/routes.ts', 'tests/home/cta.test.ts']),
      ],
      latestDelivery: { version: 2, resultId: 'result_sub_sample_hero_2', runId: 'sub_sample_hero_2', at: ago(25 * minute),
        files: ['src/pages/home/cta.tsx', 'src/routes.ts', 'tests/home/cta.test.ts'].map(file) },
      lastSource: 'self_report',
    }),
    task({
      id: csv, title: '给导出功能补上 CSV 格式', createdAt: ago(30 * hour), updatedAt: ago(6 * minute),
      projectId: 'proj_sample_billing', executor: 'codex',
      goal: '订单列表可以导出成 CSV，财务用表格软件能直接打开。', nonGoals: ['不做 Excel 格式'],
      owner: { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(5 * hour), reason: '字段定了，剩下的是写代码，由阿青派给 Codex' },
      ownerHistory: [
        { kind: 'human', display: '你', since: ago(30 * hour), reason: '先由我把导出字段定下来' },
        { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(5 * hour), reason: '字段定了，剩下的是写代码，由阿青派给 Codex' },
      ],
      criteria: criteria(csv, ago(30 * hour), '导出的文件包含订单号、金额、税额、下单时间四列', '一万条订单导出不超过 5 秒'),
      runIds: ['sub_sample_csv_1', 'sub_sample_csv_2'],
      executions: [execution('sub_sample_csv_1', 'codex', ago(4 * hour))],
      activeRun: { taskId: 'sub_sample_csv_2', submittedAt: ago(18 * minute) },
    }),
    task({
      id: sms, title: '接入新的短信服务商', createdAt: ago(4 * day), updatedAt: ago(3 * hour),
      projectId: 'proj_sample_billing', executor: '',
      goal: '验证码短信改走新服务商，旧服务商月底停用。', nonGoals: ['不迁移营销短信'],
      owner: { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(4 * day), reason: '要和服务商来回沟通' },
      ownerHistory: [{ kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(4 * day), reason: '要和服务商来回沟通' }],
      waiting: { kind: 'external', on: '短信服务商', detail: '正式签名还没批下来，测试签名发不到真实手机', since: ago(3 * hour) },
      criteria: criteria(sms, ago(4 * day), '真实手机 10 秒内收到验证码', '发送不成功时自动切回旧服务商'),
      runIds: ['sub_sample_sms_1'],
      executions: [execution('sub_sample_sms_1', 'codex', ago(8 * hour), 1, ['src/sms/provider.ts', 'src/sms/fallback.ts'])],
      latestDelivery: { version: 1, resultId: 'result_sub_sample_sms_1', runId: 'sub_sample_sms_1', at: ago(8 * hour),
        files: ['src/sms/provider.ts', 'src/sms/fallback.ts'].map(file) },
    }),
    // Every check passed on the newest result, but nobody has marked it finished yet.
    task({
      id: mail, title: '把发票邮件换成中文模板', createdAt: ago(32 * hour), updatedAt: ago(6 * hour + 20 * minute),
      projectId: 'proj_sample_billing', executor: 'codex',
      goal: '客户收到的发票邮件是中文的，金额和订单对得上。', nonGoals: ['不改发票 PDF 的版式'],
      owner: { kind: 'human', display: '你', since: ago(32 * hour), reason: '模板和文案都已经给了，派给 Codex 做' },
      ownerHistory: [{ kind: 'human', display: '你', since: ago(32 * hour), reason: '模板和文案都已经给了，派给 Codex 做' }],
      criteria: criteria(mail, ago(32 * hour), '邮件标题和正文都是中文', '邮件里的金额、税额与订单一致'),
      runIds: ['sub_sample_mail_1'],
      executions: [execution('sub_sample_mail_1', 'codex', ago(7 * hour), 1, ['src/mail/invoice.tsx', 'src/mail/invoice.zh.json'])],
      latestDelivery: { version: 1, resultId: 'result_sub_sample_mail_1', runId: 'sub_sample_mail_1', at: ago(7 * hour),
        files: ['src/mail/invoice.tsx', 'src/mail/invoice.zh.json'].map(file) },
      lastSource: 'human_confirmed',
    }),
    // Its only round failed and nothing has started since, so it waits on the reader.
    task({
      id: backup, title: '给订单库加每晚自动备份', createdAt: ago(3 * hour + 50 * minute), updatedAt: ago(3 * hour + 30 * minute),
      projectId: 'proj_sample_billing', executor: 'codex',
      goal: '订单库每晚自动备份一次，出了事能恢复到前一天。', nonGoals: ['不做异地备份'],
      owner: { kind: 'human', display: '你', since: ago(3 * hour + 50 * minute), reason: '脚本和定时任务都是代码活，派给 Codex 做' },
      ownerHistory: [{ kind: 'human', display: '你', since: ago(3 * hour + 50 * minute), reason: '脚本和定时任务都是代码活，派给 Codex 做' }],
      criteria: criteria(backup, ago(3 * hour + 50 * minute), '每晚 2 点自动生成一份备份文件', '用备份文件能在测试库里恢复出全部订单'),
      runIds: ['sub_sample_backup_1'],
      executions: [execution('sub_sample_backup_1', 'codex', ago(3 * hour + 30 * minute))],
    }),
    // A top-level task its Being handed over: the Being passed two checks itself and left the third, which needs a real phone, for the reader.
    task({
      id: pricing, title: '定价页换成新版三档价格', createdAt: ago(2 * day), updatedAt: ago(4 * hour + 30 * minute),
      projectId: 'proj_sample_site', executor: '',
      goal: '定价页显示新的三档价格，每一档写清包含什么。', nonGoals: ['不改结算流程'],
      owner: { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(2 * day), reason: '文案和页面要分开做，由阿青拆开来跟' },
      ownerHistory: [{ kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(2 * day), reason: '文案和页面要分开做，由阿青拆开来跟' }],
      waiting: { kind: 'human_check', on: '你', detail: '第 3 条要在真机上看，阿青没有真机', since: ago(4 * hour + 30 * minute) },
      criteria: criteria(pricing, ago(2 * day), '三档价格和财务给的价目表一致', '每一档都列出包含的功能', '手机上三档上下排开，不用横向滚动'),
      deliveries: [{ id: 'delivery_sample_pricing_1', version: 1, at: ago(4 * hour + 40 * minute), source: 'self_report', registeredBy: '阿青', files: pricingFiles.map(file),
        summary: '定价页已经换成新版三档价格：九个价格和价目表逐个对过，每一档下面都列了功能。手机上的排版我只在模拟窗口里看过，真机请你看一眼。' }],
      latestDelivery: { version: 1, at: ago(4 * hour + 40 * minute), deliveryId: 'delivery_sample_pricing_1', source: 'self_report', registeredBy: '阿青', files: pricingFiles.map(file) },
      artifacts: ['https://staging.example.com/pricing'],
      lastSource: 'self_report',
    }),
    task({
      id: pricingCopy, title: '写定价页三档的文案', createdAt: ago(2 * day), updatedAt: ago(30 * hour), parentId: pricing,
      closed: { outcome: 'done', at: ago(30 * hour), by: aqing, reason: '三档文案都写好了，每档一句话说清适合谁' },
      projectId: 'proj_sample_site', goal: '三档各有一句话，说清这一档适合谁。',
      owner: { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(2 * day), reason: '阿青拆出来的一件' },
      ownerHistory: [{ kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(2 * day), reason: '阿青拆出来的一件' }],
      criteria: criteria(pricingCopy, ago(2 * day), '每一档有一句话说清适合谁'),
    }),
    task({
      id: pricingPage, title: '把定价页按新文案做出来', createdAt: ago(2 * day), updatedAt: ago(5 * hour), parentId: pricing,
      closed: { outcome: 'done', at: ago(5 * hour), by: aqing, reason: '页面做好了，价格从价目表读' },
      projectId: 'proj_sample_site', goal: '定价页用新文案和新价格显示三档。',
      owner: { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(2 * day), reason: '阿青拆出来的一件' },
      ownerHistory: [{ kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(2 * day), reason: '阿青拆出来的一件' }],
      criteria: criteria(pricingPage, ago(2 * day), '页面上的价格从价目表读，不写死'),
    }),
    // Its dispatch would be seen by people outside, and no rule covers that: it waits for the reader's word before it starts.
    task({
      id: publish, title: '把新版定价页发布到线上', createdAt: ago(4 * hour + 10 * minute), updatedAt: ago(4 * hour),
      projectId: 'proj_sample_site', executor: 'claude',
      goal: '所有访客打开定价页看到的都是新版。',
      owner: { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(4 * hour + 10 * minute), reason: '定价页你看过以后就能发，由阿青派给 Claude' },
      ownerHistory: [{ kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(4 * hour + 10 * minute), reason: '定价页你看过以后就能发，由阿青派给 Claude' }],
      waiting: { kind: 'authorization', on: '你', detail: `开工会碰到${workTouchKinds(['outward'])}，要人拍板`, since: ago(4 * hour) },
      criteria: criteria(publish, ago(4 * hour + 10 * minute), '线上的定价页显示新版三档价格'),
      touches: ['outward'],
    }),
    task({
      id: notes, title: '写三月版本的发布说明', createdAt: ago(5 * hour), updatedAt: ago(5 * hour),
      projectId: 'proj_sample_site', executor: '',
      goal: '用户能看懂这一版改了什么。',
      owner: { kind: 'human', display: '你', since: ago(5 * hour), reason: '只有我知道哪些改动能往外说' },
      ownerHistory: [{ kind: 'human', display: '你', since: ago(5 * hour), reason: '只有我知道哪些改动能往外说' }],
      criteria: criteria(notes, ago(5 * hour), '每条改动都有一句用户能看懂的话'),
      workdirPolicy: 'none',
    }),
    task({
      id: feedback, title: '整理上季度的客户反馈', createdAt: ago(6 * day), updatedAt: ago(50 * minute),
      goal: '把反馈按主题归类，列出出现最多的五个问题。',
      owner: { kind: 'unclaimed', since: ago(50 * minute), reason: '读不了客户反馈表，需要有权限的人接' },
      ownerHistory: [
        { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(6 * day), reason: '文本归类，由阿青派给 DeepSeek' },
        { kind: 'unclaimed', since: ago(50 * minute), reason: '读不了客户反馈表，需要有权限的人接' },
      ],
      criteria: criteria(feedback, ago(6 * day), '每个主题至少附三条原话'),
      workdirPolicy: 'none',
    }),
    task({
      id: safari, title: '修复登录页在 Safari 下的白屏', createdAt: ago(7 * day), updatedAt: ago(2 * day), closed: { outcome: 'done', at: ago(2 * day), by: you },
      projectId: 'proj_sample_site', executor: 'codex',
      goal: 'Safari 17 打开登录页能正常显示。',
      owner: { kind: 'human', display: '你', since: ago(3 * day), reason: '最后由我在真机上确认' },
      ownerHistory: [
        { kind: 'being', id: 't_sample_aqing', display: '阿青', since: ago(7 * day), reason: '定位并修复，由阿青派给 Codex' },
        { kind: 'human', display: '你', since: ago(3 * day), reason: '最后由我在真机上确认' },
      ],
      criteria: criteria(safari, ago(7 * day), 'Safari 17 打开登录页不再白屏'),
      runIds: ['sub_sample_safari_1'],
      executions: [execution('sub_sample_safari_1', 'codex', ago(3 * day), 1, ['src/pages/login/index.tsx'])],
      latestDelivery: { version: 1, resultId: 'result_sub_sample_safari_1', runId: 'sub_sample_safari_1', at: ago(3 * day), files: [file('src/pages/login/index.tsx')] },
      acceptedDeliveryVersion: 1, lastSource: 'human_confirmed',
    }),
    task({
      id: dark, title: '给旧版后台加深色模式', createdAt: ago(9 * day), updatedAt: ago(4 * day), closed: { outcome: 'cancelled', at: ago(4 * day), by: you, reason: '旧版后台下个月下线' },
      projectId: 'proj_sample_site', executor: 'claude',
      goal: '旧版后台支持深色模式。',
      owner: { kind: 'human', display: '你', since: ago(9 * day), reason: '样式改动，派给 Claude 做' },
      ownerHistory: [{ kind: 'human', display: '你', since: ago(9 * day), reason: '样式改动，派给 Claude 做' }],
    }),
  ];

  const runs: WorkRun[] = [
    { id: 'sub_sample_tax_1', executor: 'codex', status: 'done', createdAt: ago(90 * minute), endedAt: ago(40 * minute), turns: 14 },
    { id: 'sub_sample_hero_1', executor: 'claude', status: 'done', createdAt: ago(27 * hour), endedAt: ago(26 * hour), turns: 31 },
    { id: 'sub_sample_hero_2', executor: 'claude', status: 'done', createdAt: ago(70 * minute), endedAt: ago(25 * minute), turns: 12 },
    { id: 'sub_sample_csv_1', executor: 'codex', status: 'failed', createdAt: ago(4 * hour + 5 * minute), endedAt: ago(4 * hour), turns: 1,
      error: '工作目录不存在：/Users/you/Projects/billing-old（这个项目已被移动）。改一下目录，或让它在这里新建一个。' },
    { id: 'sub_sample_csv_2', executor: 'codex', status: 'running', createdAt: ago(18 * minute), turns: 9 },
    { id: 'sub_sample_sms_1', executor: 'codex', status: 'done', createdAt: ago(9 * hour), endedAt: ago(8 * hour), turns: 22 },
    { id: 'sub_sample_mail_1', executor: 'codex', status: 'done', createdAt: ago(7 * hour + 40 * minute), endedAt: ago(7 * hour), turns: 11 },
    { id: 'sub_sample_backup_1', executor: 'codex', status: 'failed', createdAt: ago(3 * hour + 40 * minute), endedAt: ago(3 * hour + 30 * minute), turns: 3,
      error: backupError },
    { id: 'sub_sample_safari_1', executor: 'codex', status: 'done', createdAt: ago(3 * day + hour), endedAt: ago(3 * day), turns: 8 },
  ];

  const verdict = (id: string, criterionId: string, version: number, result: WorkVerdict['result'], evidence: string, at: number, by = '你', source: WorkSource = 'human_confirmed'): WorkVerdict =>
    ({ id, criterionId, deliveryVersion: version, result, evidence, judgedAt: at, judgedBy: by, source });
  const verdicts: WorkVerdict[] = [
    verdict('v_hero_1', `${hero}_c1`, 1, 'pass', '1440 和 390 两个宽度各截了一张图，都没有横向滚动条。', ago(24 * hour)),
    verdict('v_hero_2', `${hero}_c2`, 1, 'return', '点了主按钮，跳到的是 /login，不是 /signup。', ago(24 * hour)),
    verdict('v_hero_3', `${hero}_c3`, 1, 'pending', 'Lighthouse 还没测，等第 2 版一起看。', ago(24 * hour)),
    verdict('v_hero_4', `${hero}_c1`, 2, 'pass', '阿青重新截图核对：两个宽度都没有横向滚动条。', ago(20 * minute), '阿青', 'verified'),
    verdict('v_safari_1', `${safari}_c1`, 1, 'pass', '在 iPhone 15 的 Safari 17.4 上打开登录页，正常显示。', ago(2 * day)),
    verdict('v_mail_1', `${mail}_c1`, 1, 'pass', '给自己发了一封，标题和正文都是中文。', ago(6 * hour + 30 * minute)),
    verdict('v_mail_2', `${mail}_c2`, 1, 'pass', '拿三张订单对过，金额和税额都一样。', ago(6 * hour + 20 * minute)),
    verdict('v_pricing_1', `${pricing}_c1`, 1, 'pass', 'node scripts/check-prices.mjs，exit 0：九个价格都和价目表一样。', ago(4 * hour + 36 * minute), '阿青', 'verified'),
    verdict('v_pricing_2', `${pricing}_c2`, 1, 'pass', 'npm test -- pricing，exit 0：三档下面的功能列表都显示出来了。', ago(4 * hour + 34 * minute), '阿青', 'verified'),
    // The third is left for the reader, with what the Being did see: that is why the task reads 等你检查.
    verdict('v_pricing_3', `${pricing}_c3`, 1, 'pending', '我这边没有真机，只在 390 宽的模拟窗口里看过，没有横向滚动条。真机请你看一眼。', ago(4 * hour + 32 * minute), '阿青', 'self_report'),
  ];

  const decisions: WorkDecision[] = [{
    id: 'decision_sample_tax', workId: tax, question: '旧订单要不要按新税率重算？',
    options: [
      { id: 'a', label: '只算新订单', consequence: '旧订单金额不变，财务不用重新核对；两套规则要并存到月底。' },
      { id: 'b', label: '全部重算', consequence: '规则只剩一套；约 1,200 张旧订单金额会变，需要逐一通知客户。' },
    ],
    recommendation: 'A，因为月底前财务来不及把旧订单重新核一遍。',
    rule: '默认不动历史数据，除非财务明确要求。',
    status: 'open', createdAt: ago(40 * minute), createdBy: 'Codex',
  }, {
    // The question a dispatch is stopped with, in the words and with the three answers the task service asks it in.
    id: 'decision_sample_publish', workId: publish, question: `「把新版定价页发布到线上」要开工，会碰到${workTouchKinds(['outward'])}。要做的是：把新版定价页发布到线上。可以吗？`,
    options: workThresholdOptions(['outward']), status: 'open', createdAt: ago(4 * hour), createdBy: '门槛',
    threshold: { itemId: publish, touches: ['outward'], dispatch: { by: 'being', executor: 'claude', declared: { touches: ['outward'] } } },
  }];

  let seq = 0;
  const events: WorkEvent[] = [];
  const event = (at: number, workId: string, type: WorkEventType, actor: WorkEventActor, source: WorkSource, title: string, detail?: string, version?: number) => {
    seq += 1;
    events.push({ seq, id: `event_sample_${seq}`, type, at, workId, actor, source, title, ...(detail ? { detail } : {}), ...(version ? { deliveryVersion: version } : {}) });
  };
  event(ago(9 * day), dark, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(7 * day), safari, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(6 * day), feedback, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(4 * day), dark, 'work_cancelled', you, 'human_confirmed', '你取消了这个任务', '旧版后台下个月下线，不值得再做。');
  event(ago(4 * day), sms, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(3 * day), safari, 'delivery_ready', system('Codex'), 'self_report', 'Codex 交了第 1 版成果', '改了 1 个文件。', 1);
  event(ago(3 * day), hero, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(2 * day), safari, 'work_completed', you, 'human_confirmed', '你确认做完了', '在真机上看过，登录页正常显示。');
  event(ago(2 * day), tax, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(2 * day), pricing, 'work_created', you, 'human_confirmed', '你派了这个任务', '交给阿青。');
  event(ago(32 * hour), mail, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(30 * hour), csv, 'work_created', you, 'human_confirmed', '你派了这个任务', '先由你把导出字段定下来。');
  event(ago(26 * hour), hero, 'delivery_ready', system('Claude'), 'self_report', 'Claude 交了第 1 版成果', '改了 3 个文件。', 1);
  event(ago(24 * hour), hero, 'verdict_recorded', you, 'human_confirmed', '第 2 条退回', '点了主按钮，跳到的是 /login，不是 /signup。', 1);
  event(ago(23 * hour), hero, 'note_added', you, 'human_confirmed', '主按钮要去 /signup，改好再交一版');
  event(ago(8 * hour), sms, 'delivery_ready', system('Codex'), 'self_report', 'Codex 交了第 1 版成果', '改了 2 个文件。', 1);
  event(ago(7 * hour), mail, 'delivery_ready', system('Codex'), 'self_report', 'Codex 交了第 1 版成果', '改了 2 个文件。', 1);
  event(ago(6 * hour + 30 * minute), mail, 'verdict_recorded', you, 'human_confirmed', '第 1 条通过', '给自己发了一封，标题和正文都是中文。', 1);
  event(ago(6 * hour + 20 * minute), mail, 'verdict_recorded', you, 'human_confirmed', '第 2 条通过', '拿三张订单对过，金额和税额都一样。', 1);
  event(ago(6 * hour), csv, 'note_added', aqing, 'verified', '导出字段定了：订单号、金额、税额、下单时间');
  event(ago(5 * hour), csv, 'owner_changed', you, 'human_confirmed', '你交给阿青：字段定了，剩下的是写代码', '你做到：定好了导出的四列，没有动代码。阿青派给 Codex 写。');
  event(ago(5 * hour), notes, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(4 * hour + 40 * minute), pricing, 'delivery_ready', aqing, 'self_report', '阿青交了第 1 版成果', '改了 3 个文件。', 1);
  event(ago(4 * hour + 30 * minute), pricing, 'waiting_set', aqing, 'self_report', '阿青请你检查', '第 3 条要在真机上看，阿青没有真机。');
  event(ago(4 * hour + 10 * minute), publish, 'work_created', aqing, 'self_report', '阿青记了这个任务', '定价页你看过以后就能发。');
  event(ago(4 * hour), publish, 'decision_opened', { kind: 'system', id: 'threshold', display: '门槛' }, 'external_receipt', '开工前有一件事要你定', `会碰到${workTouchKinds(['outward'])}：把新版定价页发布到线上。`);
  event(ago(4 * hour), csv, 'run_finished', system('Codex'), 'external_receipt', '第 1 轮没有交成果', '工作目录不存在：/Users/you/Projects/billing-old（这个项目已被移动）。');
  event(ago(3 * hour + 50 * minute), backup, 'work_created', you, 'human_confirmed', '你派了这个任务');
  event(ago(3 * hour + 30 * minute), backup, 'run_finished', system('Codex'), 'external_receipt', '第 1 轮没有交成果', backupError);
  // Everything from here on arrived while the reader was away.
  event(ago(3 * hour), sms, 'waiting_set', aqing, 'verified', '开始等短信服务商', '正式签名还没批下来，测试签名发不到真实手机。');
  event(ago(70 * minute), hero, 'run_started', system('Claude'), 'external_receipt', 'Claude 开始第 2 轮');
  event(ago(50 * minute), feedback, 'owner_changed', aqing, 'self_report', '阿青把任务放回待认领', '阿青做到：派给 DeepSeek 跑了一轮，读不了客户反馈表，一条都没归类。需要有权限的人接。');
  event(ago(40 * minute), tax, 'decision_opened', system('Codex'), 'self_report', 'Codex 有一件事要你定', '旧订单要不要按新税率重算？');
  event(ago(25 * minute), hero, 'delivery_ready', system('Claude'), 'self_report', 'Claude 交了第 2 版成果', '改了 3 个文件。', 2);
  event(ago(20 * minute), hero, 'verdict_recorded', aqing, 'verified', '第 1 条通过', '阿青重新截图核对：两个宽度都没有横向滚动条。', 2);
  event(ago(18 * minute), csv, 'run_started', system('Codex'), 'external_receipt', 'Codex 开始第 2 轮');

  // Updates from before the reader left carry a read mark: the reader's on what others wrote, the Being's on what the reader wrote.
  for (const entry of events.slice(0, events.length - workSampleAwayCount)) entry[entry.actor.kind === 'human' ? 'beingReadAt' : 'readAt'] = entry.at + 5 * minute;

  // 「规则与设置」. The words are the ones the task service starts with, less the one the reader removed, plus the one the Being added.
  // What the Being changed has no read mark: the entry says so until the panel is opened.
  const change = (id: string, at: number, by: 'human' | 'being', reason: string | null) => ({ id: `event_sample_${id}`, at, by, reason, ...(by === 'human' ? { readAt: at } : {}) });
  const settings: WorkSettingsView = {
    settings: { graceMinutes: 15, autoRunLimit: 5, autoRunHours: 12 },
    meta: workSettings,
    changes: [
      { ...change('setting_1', ago(2 * day), 'human', '这周白天都在开会，晚上才有空看'), key: 'autoRunHours', from: 8, to: 12 },
      { ...change('setting_2', ago(3 * hour + 10 * minute), 'being', null), key: 'autoRunLimit', from: 10, to: 5 },
    ],
    revert: { key: 'autoRunHours', from: 12, to: 8 },
    keywords: {
      irreversible: ['push --force', 'force push', 'rm -rf', 'drop table', 'truncate'],
      outward: ['deploy', '部署', '上线', 'merge 到 main', 'merge 到 master', '合进主干', '合进 main', '合进 master', '发邮件', 'send email', '发帖', '发布', 'publish', '群发'],
      spend: ['付费', '购买', 'purchase'],
      others: [],
    },
    keywordChanges: [
      { ...change('keyword_1', ago(day), 'human', '订阅邮件列表是免费的'), touch: 'spend', word: '订阅', change: 'removed' },
      { ...change('keyword_2', ago(5 * hour), 'being', '群发是发给外面的人看的'), touch: 'outward', word: '群发', change: 'added' },
    ],
    rules: [
      { id: 'rule_sample_1', project: 'proj_sample_billing', touch: 'spend', keyword: '续费', by: '你', at: ago(6 * day), fromDecision: 'decision_sample_renewal' },
      // Taken back a day ago, which is why the dispatch above is asked about again.
      { id: 'rule_sample_2', project: 'proj_sample_site', touch: 'outward', by: '你', at: ago(12 * day), fromDecision: 'decision_sample_preview',
        revokedAt: ago(day), revokedBy: '你' },
    ],
    projects: [{ ...change('project_1', ago(4 * hour + 50 * minute), 'being', '定价页的文案在这个仓库里，要改就得先登记'), directory: '/Users/you/Projects/site-copy' }],
    unseen: ['event_sample_setting_2', 'event_sample_keyword_2', 'event_sample_project_1'],
  };

  return { items, runs, events, decisions, verdicts, goals, projects, people, settings };
}

/**
 * The sample in other shapes, by the name the preview asks for them with (`?case=`).
 *
 * `empty` has no task and no goal: the home before anything was sent. `nogoal` is the sample with no goal over any
 * task. `multi` is the sample grown to six goals, four projects, of which one gives its tasks no goal, and twenty-six
 * tasks: some below another task, some under a goal and waiting for the reader, some in no project. Two of the goals
 * are done, each with what came of it. Three are there to find something out: the tasks of two are in no project, three
 * under the one that is open and two under the one that is done, and the third was written two hours ago and has no task yet.
 */
export const workSampleCases: Record<'empty' | 'nogoal' | 'multi', (now: number) => WorkBoardData> = {
  empty: now => ({ ...workSample(now), items: [], runs: [], events: [], decisions: [], verdicts: [], goals: [], projects: [] }),
  nogoal: now => {
    const sample = workSample(now);
    return { ...sample, goals: [], projects: sample.projects.map(project => ({ ...project, goalId: undefined })), items: sample.items.map(item => ({ ...item, goalId: '' })) };
  },
  multi: now => {
    const sample = workSample(now);
    const ago = (milliseconds: number) => now - milliseconds;
    /** A goal as it was written, and, when it is done, as it was closed: the second version is the one with the conclusion. */
    const goal = (id: string, title: string, outcome: string, at: number, owner: WorkGoalOwnerDraft, closed?: { at: number; conclusion: string }): WorkGoal => ({
      id, title, outcome, acceptanceCriteria: [], status: closed ? 'done' : 'active', version: closed ? 2 : 1, createdAt: at, updatedAt: closed?.at ?? at,
      owner: { ...owner, since: at }, ...(closed ? { conclusion: closed.conclusion } : {}),
      history: [{ title, outcome, acceptanceCriteria: [], owner, version: 1, at },
        ...(closed ? [{ title, outcome, acceptanceCriteria: [], conclusion: closed.conclusion, owner, version: 2, at: closed.at }] : [])],
    });
    const being: WorkGoalOwnerDraft = { kind: 'being', id: 't_sample_aqing', display: '阿青' };
    const projects: WorkProject[] = [
      ...sample.projects.map(project => project.id === 'proj_sample_billing' ? { ...project, goalId: 'goal_sample_billing' } : project),
      { id: 'proj_sample_support', name: '客服邮箱', directory: '/Users/you/Projects/support-mail', createdAt: ago(30 * day), goalId: 'goal_sample_support' },
      { id: 'proj_sample_tools', name: '内部工具', directory: '/Users/you/Projects/tools', createdAt: ago(15 * day) },
    ];
    const given = (projectId: string) => projects.find(project => project.id === projectId)?.goalId || '';
    const aqingOwns = (since: number, reason: string) => {
      const owner = { kind: 'being' as const, id: 't_sample_aqing', display: '阿青', since, reason };
      return { owner, ownerHistory: [owner] };
    };
    const task = (fields: Partial<WorkBoardItem> & Pick<WorkBoardItem, 'id' | 'title' | 'createdAt'>): WorkBoardItem => ({
      description: '', projectId: '', goalId: given(fields.projectId || ''), executor: '', priority: 'none', labels: [], dueDate: '', parentId: '',
      updatedAt: fields.createdAt, runIds: [], artifacts: [], notes: [],
      criteria: [{ id: `${fields.id}_c1`, text: '做出来的东西有人看过，能用', addedAt: fields.createdAt, addedBy: '你' }], ...fields,
    });
    const done = (at: number, reason: string) => ({ updatedAt: at, closed: { outcome: 'done' as const, at, by: aqing, reason } });
    const shifts = 'work_sample_shifts';
    /** A task that finds something out: under a goal, in no project, with no directory to work in. */
    const study = (goalId: string, fields: Partial<WorkBoardItem> & Pick<WorkBoardItem, 'id' | 'title' | 'createdAt'>) =>
      task({ goalId, workdirPolicy: 'none', ...aqingOwns(fields.createdAt, '阿青自己去查'), ...fields });
    return {
      ...sample,
      goals: [
        ...sample.goals,
        goal('goal_sample_billing', '把结算服务做稳', '月底结账那几天不出错，出了错能当天恢复。', ago(35 * day), being),
        goal('goal_sample_support', '把客服邮箱迁到新域名', '客户发到旧地址的信一封不丢。', ago(30 * day), being,
          { at: ago(6 * day), conclusion: '迁完了：旧地址的来信都转到新地址，回信的签名也都换了。' }),
        goal('goal_sample_reports', '弄清要不要自建报表', '有一个能照着办的结论：自建，还是买现成的。', ago(4 * day), being),
        goal('goal_sample_search', '弄清站内搜索要不要换', '知道搜索慢在哪儿，换不换有个说法。', ago(9 * day), being,
          { at: ago(2 * day), conclusion: '不换：搜索慢是因为索引一天才重建一次，改成每小时重建就够了。换一套要三周，还得重做权限，不值。' }),
        // Written two hours ago, with no task under it yet, and nobody to push it: the reader left it for later.
        goal('goal_sample_replies', '弄清客服要不要上自动回复', '知道哪几类问题能自动回，上不上有个说法。', ago(2 * hour), { kind: 'unclaimed' }),
      ],
      projects,
      items: [
        ...sample.items.map(item => ({ ...item, goalId: given(item.projectId) })),
        // A goal that finds something out. Its tasks are in no project: one is done, one is under way, one has not begun.
        study('goal_sample_reports', {
          id: 'work_sample_reports_tools', title: '查现成的报表工具', createdAt: ago(4 * day),
          goal: '列出三家，各自多少钱、多久能接上。', ...done(ago(3 * day), '比了三家，比较表在 notes/tools.md'),
        }),
        study('goal_sample_reports', {
          id: 'work_sample_reports_build', title: '估自建要多久', createdAt: ago(4 * day), updatedAt: ago(50 * minute), executor: 'claude',
          goal: '按现在的人手，自建一套要几周。', runIds: ['sub_sample_reports_1'], activeRun: { taskId: 'sub_sample_reports_1', submittedAt: ago(50 * minute) },
        }),
        study('goal_sample_reports', {
          id: 'work_sample_reports_ask', title: '问三个组现在怎么出报表', createdAt: ago(3 * day), updatedAt: ago(20 * hour),
          goal: '知道每个组每周花多少时间在报表上。',
        }),
        // One that found it out: both tasks are done, and the goal says what came of it.
        study('goal_sample_search', {
          id: 'work_sample_search_slow', title: '查搜索慢在哪一步', createdAt: ago(9 * day),
          ...done(ago(5 * day), '慢在索引：一天才重建一次，新内容搜不到'),
        }),
        study('goal_sample_search', {
          id: 'work_sample_search_cost', title: '估换一套搜索要多久', createdAt: ago(8 * day),
          ...done(ago(3 * day), '三周，还要重做权限'),
        }),
        // Under the first goal, and nobody waits for the reader on it.
        task({
          id: 'work_sample_signup', title: '注册页换成新版表单', createdAt: ago(26 * hour), updatedAt: ago(12 * minute),
          projectId: 'proj_sample_site', executor: 'claude', goal: '注册只填邮箱和密码两项。',
          ...aqingOwns(ago(26 * hour), '表单字段定了，由阿青派给 Claude'),
          runIds: ['sub_sample_signup_1'], activeRun: { taskId: 'sub_sample_signup_1', submittedAt: ago(12 * minute) },
        }),
        // The third goal: everything under it is done, so by goal it is a row of 做完的目标.
        task({
          id: 'work_sample_forward', title: '旧地址的来信自动转到新地址', createdAt: ago(12 * day), projectId: 'proj_sample_support',
          ...aqingOwns(ago(12 * day), '转发规则由阿青来配'), ...done(ago(8 * day), '发了十封测试信，都转到了'),
        }),
        task({
          id: 'work_sample_signature', title: '把回信的签名换成新域名', createdAt: ago(10 * day), projectId: 'proj_sample_support',
          ...aqingOwns(ago(10 * day), '模板由阿青来改'), ...done(ago(6 * day), '五个模板都换了'),
        }),
        // A project under no goal: a task with two below it, one of them done.
        task({
          id: shifts, title: '给值班表加自动排班', createdAt: ago(3 * day), updatedAt: ago(2 * hour), projectId: 'proj_sample_tools',
          goal: '每周一自动排出下一周的值班表。', ...aqingOwns(ago(3 * day), '要拆成两件来做，由阿青跟'),
        }),
        task({
          id: 'work_sample_shifts_rule', title: '把排班规则写成配置', createdAt: ago(3 * day), parentId: shifts, projectId: 'proj_sample_tools',
          ...aqingOwns(ago(3 * day), '阿青拆出来的一件'), ...done(ago(28 * hour), '规则都在一个文件里，改了不用重新发版'),
        }),
        task({
          id: 'work_sample_shifts_job', title: '每周一早上自动跑一次排班', createdAt: ago(3 * day), updatedAt: ago(35 * minute), parentId: shifts,
          projectId: 'proj_sample_tools', executor: 'codex', ...aqingOwns(ago(3 * day), '阿青拆出来的一件'),
          runIds: ['sub_sample_shifts_1'], activeRun: { taskId: 'sub_sample_shifts_1', submittedAt: ago(35 * minute) },
        }),
        // In no project at all.
        task({
          id: 'work_sample_onboarding', title: '整理新人入职要办的事', createdAt: ago(28 * hour), updatedAt: ago(9 * hour),
          goal: '新人第一天知道要找谁、要装什么。', workdirPolicy: 'none', ...aqingOwns(ago(28 * hour), '先由阿青问一圈各组'),
        }),
      ],
      runs: [
        ...sample.runs,
        { id: 'sub_sample_signup_1', executor: 'claude', status: 'running', createdAt: ago(12 * minute), turns: 4 },
        { id: 'sub_sample_shifts_1', executor: 'codex', status: 'running', createdAt: ago(35 * minute), turns: 7 },
        { id: 'sub_sample_reports_1', executor: 'claude', status: 'running', createdAt: ago(50 * minute), turns: 5 },
      ],
    };
  },
};
