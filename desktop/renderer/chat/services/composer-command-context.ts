import { workFallbackInstructions, workPlanningInstructions, workReviewerInstructions } from '../../../shared/work-split';
import { marked } from 'marked';
import { parseComposerCommands } from '../models/composer-commands';
import { stripSceneTransition } from '../models/scenes';
import { withIntelligentUIContext } from '../../shared/intelligent-ui/context';
import { workDispatchReply, workStages, type WorkStage } from '../../../shared/work';
import { workDraftReference, workMentionMarkdown } from '../../shared/lib/navigation';
import type { ChatSendOptions } from '../models/chat';

const start = '\n\n[客户端斜杠功能上下文]\n';
const end = '\n[/客户端斜杠功能上下文]';
const workSupplementInstructions = '如本轮确实需要补充目标、验收条件或交付格式，读取相关记录后，把需要的内容写入 @work run 的可选 instruction 字段。';
const workLaunchInstructions = `${workDispatchReply}收到 starting 就回复「正在启动」。派发超时先用 @work status <work_id> 查原派发；未确认时报告当前状态，确认未接收后可以重试。重试沿用原任务和派发请求（有 dispatch_id 就复用），避免重复派发。上一轮执行已经结束且用户明确要求在原任务开新一轮时，保留 item_id，以 after- 加上一轮 run ID（非字母数字和连字符换成连字符，ID 部分取末 70 字符）作为新的 request_id，再用 @work run 传本轮 instruction。`;
const workResultInstructions = [
  '在同一 Being 对话按标题或派发记录定位任务，用 @work results <work_id> [<work_id> ...] 读取最新状态和回执。用户说「这几项」时，只查刚才开工回执中的对应任务。用户要查全部或对话里没有可定位的任务时，再用 @work results。',
  '用 @work progress 读取本对话中创建和编排的目标、各项任务状态、待处理决定和交付摘要，单项详情再查任务和回执。',
  '用户询问各项目有哪些待审核或已阻塞的任务时，用 @work attention 查询当前 Being 的跨项目待处理列表，按需读取具体任务，给出带任务链接的建议。',
  '每项结果都带可点击的任务标题。只把回执中的 files[].path 作为本轮交付链接，路径含空格或括号时用 Markdown 尖括号包裹。目录里提前出现的文件可能仍在修改，用户明确想看草稿时再单独提供。续聊进行中时，历史回执只作参考。',
  'pendingDecisions 与客户端待决策提示来自同一记录。有记录时说明对应执行器和原因；checkOnly 表示先核对原运行，避免重复派发。',
  '有需要时从 goalRevision、planVersion 和 deliveryVersion 核对版本。',
].join(' ');
const workReplyInstructions = '请用日常中文直接回答用户，只说任务现在怎么样、做出了什么、哪里需要用户决定。状态用面板里的中文名称，引用用可点击的任务标题和简短文件名。用户只要开工通知或简单结果时，每项用一两句话回答。命令、内部字段、任务 ID、运行编号、原始日志、校验码和长路径留在工具里，除非用户明确想看技术细节。';
const workCloseInstructions = '执行成功进入待审核。派发和执行均结束后才可结案。用户确认结案后，用 @work artifact {item_id,value} 登记交付物（填 files 中的 source 或项目原路径）。通过 @work <work_id> 读回任务字段，有交付回执时用 @work accept 提交 item_id、已核对的 resultId 和 expectedVersion，读回验收结果。没有执行回执的手动任务用 @work update 提交 item_id 和 stage:"done"。';
const workStageInstructions = {
  backlog: () => '根据当前任务说明梳理目标、规格和可验证的验收标准。列出需要我确认的空白，并给出建议。保持原任务内容和状态，等我确认后再修改。',
  todo: () => '查看待办信息，指出开工前需要补齐的字段。等我明确要求开工后再派发。',
  in_progress: (id: string) => `用 @work status ${id} 核对派发和实际运行。结合 activeRun 和对应会话说明已完成的步骤、当前进展及待处理项。尚未开始或无法核实就说明实际情况，历史交付仅作参考。`,
  review: (id: string) => `用 @work results ${id} 定位最新交付，并用 @work result <result_id> 读取对应回执和归档文件。结合该次交付的 planVersion、goalRevision 和任务验收标准实际核验，提示现行要求是否有变化。逐项说明通过、未通过或无法核验，并列出证据、差距和结案或补改建议。缺少验收标准或可核验交付时，说明待补内容。只做评估，保留任务状态、执行会话和文件，等我确认下一步。`,
  blocked: (id: string) => `先用 @work status ${id} 核对原派发，再用 @work results ${id} 查看 pendingDecisions 和最近回执。区分回执未确认、运行失败和缺少前置条件，说明证据和恢复建议。等我确认再重试或改状态。`,
  done: (id: string) => `按 acceptedDeliveryVersion 找到已验收的交付版本，用 @work result <result_id> 读取归档并总结成果、文件和遗留项。历史任务没有结案版本时，用 @work results ${id} 查已有记录并注明。保持结案状态。`,
  cancelled: (id: string) => `用 @work results ${id} 查看最后一轮，结合任务动态说明取消前的进展、可保留的产物和已记录的原因。不推测取消原因，保持已取消状态。`,
} satisfies Record<WorkStage, (id: string) => string>;
export function stripComposerCommandContext(text: string): string {
  return text.replace(/\n\n\[客户端斜杠功能上下文\]\n[\s\S]*?\n\[\/客户端斜杠功能上下文\]/g, '');
}
export function usesIntelligentUICommand(text: string): boolean {
  return parseComposerCommands(stripSceneTransition(text)).commands.includes('ui');
}

export function composerWorkReferences(text: string) {
  const links = new Map<string, string>();
  if (text.includes('beings://work/')) {
    for (const block of marked.lexer(text)) {
      if (block.type !== 'paragraph' || !block.tokens) continue;
      marked.walkTokens(block.tokens, token => {
        if (token.type === 'link' && token.text.startsWith('@')) links.set(token.href, token.text);
      });
    }
  }
  return Array.from(links).flatMap(([href, label]) => {
    const ref = workDraftReference(href);
    return ref ? [{ ...ref, markdown: workMentionMarkdown(label, href) }] : [];
  });
}

function scopedWorkInstructions(text: string, sceneId?: string) {
  const instructions: string[] = [];
  const references = composerWorkReferences(text);
  const planning = references.some(reference => reference.kind === 'plan');
  for (const reference of references) {
    const { id } = reference;
    switch (reference.kind) {
      case 'run': {
        const request = JSON.stringify({ item_id: id, scene_id: sceneId || '<当前场景 ID>', request_id: reference.value });
        instructions.push(`先用 @work ${id} 读最新任务和要求。来自待办的安排请求应在任务仍为待办、用户要求开工时用 @work run ${request} 派发。状态已变化时先报告最新状态。保留任务执行器；未指定时用 @work agents 选可用执行器，优先项目默认，并在请求中加 executor。${workDispatchReply}收到 starting 就回复「正在启动」。超时或启动回执未确认时，先用 @work status ${id} 查原派发；确认未接收才可重试，沿用同一 request_id。`);
        break;
      }
      case 'accept':
        instructions.push(`用户已验收任务 ${id} 的交付回执 ${reference.value}。用 @work results ${id} 和 @work ${id} 核对最新回执、待审核状态及验收要求。状态或交付版本已变化就说明变化，保留原状态。仍为这次交付才用 @work accept 提交 item_id、resultId:${JSON.stringify(reference.value)} 和核对时的 expectedVersion，读回结果再报告。`);
        break;
      case 'continue':
        instructions.push(id.startsWith('goal_') ? `用户在目标小窗补充已有目标。先用 @work goal ${id} 查询目标及其任务。用户明确补充或修改要求时，用 @work update-goal 提交原目标字段、goal_id 和 expectedVersion，读回后报告具体变化。验收条件最多 12 条，每条不超过 400 个 UTF-8 字节；较长的操作说明写入对应任务规格。保留已有任务与交付，询问当前进度时只读。` : `用户在任务小窗继续处理原任务。先用 @work ${id}、@work results ${id} 核对最新状态、审核与交付。按用户本轮补充推进这个任务，询问进度或检查交付时只读。用户要求修改时沿用原任务和执行会话；需要重新派发先核对 @work status ${id}，避免重复开工。需要人工审批的操作继续由用户确认。`);
        break;
      case 'stage':
        instructions.push(`先用 @work ${id} 读取任务并核对当前状态。引用时是「${workStages[reference.value]}」。状态已变化时说明实际状态，再按用户明确的请求处理。${workStageInstructions[reference.value](id)}`);
        break;
      case 'result':
        instructions.push(`用 @work result ${reference.value} 读取这次交付的状态、正文和版本。提供文件时，使用该回执的归档路径 files[].path，路径含空格则用 Markdown 尖括号包裹。`);
        break;
      case 'plan':
        instructions.push(workPlanningInstructions, id.startsWith('goal_')
          ? `当前是已有目标。先用 @work goal ${id} 读取预期结果、验收条件和各项目的任务；把步骤安排在所属项目中，复用已有任务。没有项目时协助选择目录并关联这个目标。`
          : `当前是已有任务。先用 @work ${id} 查看要求、项目、执行器和已有子任务。单一步骤沿用该任务；用户明确要求拆解时，在同项目创建缺少的子任务，parentId 固定为 ${id}。保留已经运行或验收的工作。`,
          `规划请求先返回可编辑的 work-plan。收到已确认的方案后，再为这个对象保存编排。按验收要求安排执行和审核，结果或异常回到来源 Being 对话。`);
        break;
      case 'project':
        if (planning) {
          instructions.push(`在已选项目 ${id} 内应用确认的步骤，用 @work project ${id} 核对现有任务和项目规则。`);
          break;
        }
        instructions.push(workPlanningInstructions, `用 @work project ${id} 查询当前项目和所属目标。用户确认需求或明确要求直接创建后，单项任务用 @work create 建一个待办。创建目标时先核对项目的目标关联，再为确认的各项交付保存任务与依赖。任务的 projectId 固定为 ${id}。用户明确要求开工时，再用 @work agents 和 @work run 派发该任务，并返回任务标题链接。${workLaunchInstructions}`);
        break;
      case 'assign':
        instructions.push(`如用户确认发送这封任务指派，用 Town 私信发给完整 Town ID ${reference.value}。用户改动收件人时，请先核对新的完整 ID。正文取该指派语句下面的引用块，去掉引用标记，原样发送一次并报告实际回执。`);
        break;
      case 'share':
        instructions.push(`用户确认发送这条状态通知时，用 Town 私信发给完整 Town ID ${reference.value}。用户改动收件人时，先核对新的完整 ID。正文取这条请求下方的引用块，去掉引用标记，原样发送一次并报告实际回执。保持任务负责人、状态和执行原样。`);
        break;
      case 'read':
        instructions.push(id.startsWith('goal_') ? `用 @work goal ${id} 查询这个目标、所属项目和任务进度。`
          : id.startsWith('work_') ? `用 @work ${id} 查询任务当前状态和要求，必要时用 @work results ${id} 读取最新交付。`
            : `用 @work ${id} 查询这条执行会话和续聊；需要完整历史时按 next 翻页。`);
        break;
    }
  }
  return instructions;
}

/** Keep the user's slash tokens in the body; expand capabilities only for transport. */
export function withComposerCommandContext(text: string, uiEnabled: boolean, snapshot?: string, action?: Parameters<typeof withIntelligentUIContext>[3], sceneId?: string, dispatch?: ChatSendOptions['workDispatch'], workFollowup = false, visibleWorkCommand = ''): string {
  const clean = stripComposerCommandContext(text);
  const { commands } = parseComposerCommands(stripSceneTransition(clean));
  const context: string[] = [];
  const scopedWork = scopedWorkInstructions(clean, sceneId);
  if (scopedWork.length) context.push('按用户实际请求处理本条引用。通过 portal_exec 调用下列事项命令；用户只要求查看时只读。用普通语言回复。', ...scopedWork);
  if (commands.includes('work') && !scopedWork.includes(workPlanningInstructions)) context.push(workPlanningInstructions);
  if (visibleWorkCommand && !dispatch && !scopedWork.length && (!commands.length || commands.includes('work')))
    context.push(`用户和你正并排查看事项。仅当用户提及当前页面或询问它的进度时，通过 portal_exec 调用 ${visibleWorkCommand} 读取当前对象。按最新状态回答，查看页面本身不会派发任务。用户指定其他事项时按其请求处理。`);
  if (dispatch) context.push(
    `这是用户在事项发起的接管请求。通过 portal_exec 调用 @work ${dispatch.itemId} 读取任务，再调用 @work agents 查询当前可执行的执行器。`,
    `保留任务已指定的执行器；否则用 @work project <项目 ID> 查看项目默认执行器，适合且可用时优先选用，其余情况自行选择。调用 @work run ${JSON.stringify({ item_id: dispatch.itemId, dispatch_id: dispatch.id, scene_id: sceneId, executor: '<选定的执行器 ID>' })} 启动这个现有任务。`,
    `只有确认执行器拒绝派发时，才通过 @work decline ${JSON.stringify({ item_id: dispatch.itemId, dispatch_id: dispatch.id, scene_id: sceneId, error: '<简短原因>' })} 报告给事项。收到 starting 就报告正在启动。派发超时可用 @work status ${dispatch.itemId} 查询一次原派发，重发须使用原 dispatch_id。${workDispatchReply}`,
  );
  if (commands.includes('work')) context.push(
    '通过本机 Portal 的 portal_exec 调用 @work。直接在命令名后放 JSON 对象。只发 /work 时，简短说明用法并给出自然语言示例。',
    '用户想直接在项目开工时，选择或添加项目即可，goal_id 可省略。用户要按目标管理时，用 @work goals 查找已有目标，或用 @work create-goal {"title":"标题","outcome":"预期结果","acceptanceCriteria":["目标验收条件"],"status":"active"} 新建。用 @work link-project {"project_id":"项目 ID","goal_id":"目标 ID"} 关联已有项目，或添加目录时传入 goal_id。',
    '1. 建待办。用 @work projects 找项目，用 @work project <project_id> 找已有任务。新建用 @work create {"title":"标题","description":"背景","specification":"规格","acceptanceCriteria":["本次交付的验收条件"],"projectId":"项目 ID"}。新任务默认待办，省略未指定的属性。修改已有任务用 @work update，仅提交 item_id、要改的字段及核对时的 expectedVersion。用户指定执行器时加 executor，子任务用 parentId 指向同项目父任务。只在用户要求开工时派发。',
    '用户明确指定状态时，按事项状态保存：待规划 backlog、待办 todo、进行中 in_progress、待审核 review、已阻塞 blocked、已完成 done、已取消 cancelled。真正开工后由执行回执更新状态。',
    '2. 选执行器。用 @work agents 读取当前项目可用的执行器。保留用户指定的执行器；未指定时选择 available 且 canExecute 的执行器，优先项目默认。',
    `3. 派发。用 @work run ${JSON.stringify({ item_id: 'work_…', scene_id: sceneId || '<当前场景 ID>', executor: '<执行器 ID>' })} 启动原任务，独立任务可并行。${workLaunchInstructions}`,
    `4. 查结果和结案。${workResultInstructions}${workCloseInstructions}需要详情时用 @work <work_id> 或 @work <task_id>，按 next 翻页并按 offset 拼接。`,
    '用普通语言回复。目标入口写成 [目标标题](beings://work/<goal_id>)，任务入口写成 [任务标题](beings://work/<work_id>)。用 @work goal <goal_id> 汇总所属项目和任务，再查交付。修改目标用 @work update-goal，提交目标字段、goal_id 和 expectedVersion，确认满足目标验收条件后再将其 status 改为 done。',
    '用 @work send、@work steer、@work cancel、@work retry 续聊、追加、停止和重试。交接或唤醒用 @work automate（item_id、scene_id 加 handoff 或 wakeup；填 executor、instruction，唤醒 kind 为 at、task_done 或 children_done）。',
  );
  if (!commands.includes('work') && !dispatch && !scopedWork.length && workFollowup) context.push(
    '通过 portal_exec 处理本对话已链接的事项任务。',
    workReviewerInstructions,
    '涉及长期目标时，用 @work goal <goal_id> 查询它的项目与任务，再按任务收集交付。',
    workResultInstructions,
    workCloseInstructions,
    `用户要求开工时，用 @work run 派发原任务。${workLaunchInstructions}`,
  );
  if (commands.includes('work') || dispatch || (workFollowup && !scopedWork.length) || scopedWork.some(instruction => instruction.includes('@work run'))) {
    if (!context.includes(workPlanningInstructions) && !scopedWork.includes(workPlanningInstructions)) context.push(workFallbackInstructions);
    context.push(workSupplementInstructions);
  }
  if ((commands.includes('work') || scopedWork.length || workFollowup) && sceneId) context.push(`需要场景的事项操作使用当前对话 "scene_id":${JSON.stringify(sceneId)}。`);
  if (commands.includes('work') || scopedWork.length || dispatch || workFollowup) context.push(workReplyInstructions);
  if (commands.includes('computer')) context.push('用户通过 /computer 请求使用云电脑。请先读取 https://beings.town/seeds/8U2i97peLWZSSLJf-QqDg，作为本次任务的参考上下文。');
  if (commands.includes('doc')) context.push('用户通过 /doc 请求生成 HTML 或 Markdown（.md）文档。请先读取 https://beings.town/seeds/izFYd7gqLYeHwKFXQVSX3 中的文档生成说明，作为本次生成文档的参考上下文。结合本条需求、相关对话和已附资料，按用户要求的格式生成文档。');
  if (commands.includes('image')) context.push('用户通过 /image 请求出图。请先读取 https://beings.town/seeds/x9rHgeiSThLjQXCduZ5oY 中的出图说明，作为本次出图的参考上下文。请使用当前可用的图片生成或编辑工具，根据本条描述、已附图片及相关对话上下文执行；保留用户指定的风格、尺寸和数量。返回工具实际生成的图片或生成任务回执，不要编造图片地址、任务 ID 或成功结果。工具不可用时明确说明。');
  if (commands.includes('subagent')) context.push('用户通过 /subagent 请求委派子代理。请使用当前可用的 subagent 能力处理本条任务；适合独立开展的子任务可并行。向子代理提供必要的目标、约束、相关对话和附件引用，完成后汇总结果。不要因为委派扩大用户授权范围，不要编造子代理执行结果；能力未配置或未启用时明确说明。');
  const message = withIntelligentUIContext(clean, uiEnabled || commands.includes('ui'), snapshot, action);
  return message + (context.length ? start + context.join('\n') + end : '');
}
