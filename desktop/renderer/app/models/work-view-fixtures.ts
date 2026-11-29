/**
 * Sample tasks for the Work board. They are shown, clearly labelled, when the task service cannot
 * be read at all, so the interface can be reviewed before the backend lands.
 *
 * Coverage: all seven states (排队中 is the unclaimed task), one open decision, one returned check (第 1 版) with the
 * re-submitted 第 2 版 waiting, one task whose checks all passed and only waits to be marked
 * finished, one task whose only round failed with nothing started since, one handoff (from you to a Being, who sent it
 * to an executor: owners are people and Beings, an executor only runs), one unclaimed task, a line of yours the Being has read, and seven updates that arrived while the
 * reader was away.
 */
import type { WorkProject } from '../../../shared/types';
import type { WorkBoardData, WorkBoardItem, WorkPerson, WorkRun } from './work-board';
import type {
  WorkCriterion, WorkDecision, WorkDeliveryFile, WorkEvent, WorkEventActor, WorkEventType, WorkExecutionVersion,
  WorkGoal, WorkSource, WorkVerdict,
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
    description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '',
    updatedAt: fields.createdAt, runIds: [], artifacts: [], notes: [], ...fields,
  });

  const goals: WorkGoal[] = [{
    id: 'goal_sample_site', title: '三月前把新版官网上线', outcome: '新访客能在首页看懂产品并完成注册。',
    acceptanceCriteria: ['首页、定价页、注册页全部换成新版'], status: 'active', version: 1,
    createdAt: ago(20 * day), updatedAt: ago(20 * day),
    history: [{ title: '三月前把新版官网上线', outcome: '新访客能在首页看懂产品并完成注册。', acceptanceCriteria: ['首页、定价页、注册页全部换成新版'], version: 1, at: ago(20 * day) }],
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
    task({
      id: notes, title: '写三月版本的发布说明', createdAt: ago(5 * hour), updatedAt: ago(5 * hour),
      projectId: 'proj_sample_site', executor: '',
      goal: '用户能看懂这一版改了什么。',
      owner: { kind: 'human', display: '你', since: ago(5 * hour), reason: '只有我知道哪些改动要对外说' },
      ownerHistory: [{ kind: 'human', display: '你', since: ago(5 * hour), reason: '只有我知道哪些改动要对外说' }],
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

  return { items, runs, events, decisions, verdicts, goals, projects, people };
}
