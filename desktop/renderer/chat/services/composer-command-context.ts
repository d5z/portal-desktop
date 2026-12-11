import { workFallbackInstructions, workPlanningInstructions, workReviewerInstructions } from '../../../shared/work-split';
import { marked } from 'marked';
import { beingThemeDraftPrompt, type BeingThemeProposal } from '../../../shared/being-theme';
import { parseComposerCommands } from '../models/composer-commands';
import { stripSceneTransition } from '../models/scenes';
import { withIntelligentUIContext } from '../../shared/intelligent-ui/context';
import { workDispatchReply, workStages, type WorkStage } from '../../../shared/work';
import { workDraftReference, workMentionMarkdown } from '../../shared/lib/navigation';
import type { ChatSendOptions } from '../models/chat';

const start = '\n\n[客户端斜杠功能上下文]\n';
const end = '\n[/客户端斜杠功能上下文]';
const workSupplementInstructions = '如本轮确实需要补充目标、验收条件或交付格式，读取相关记录后，把需要的内容写入 @work run 的可选 instruction 字段。';
const workLaunchInstructions = `${workDispatchReply}收到 starting 就回复「正在启动」。派发超时先用 @work status <work_id> 查原派发；未确认时报告当前状态，确认未接收后可以重试。重试沿用原任务和派发请求（有 dispatch_id 就复用），避免重复派发。用户要求继续原执行会话时，先用 run.list 取得最近执行的 task_id；运行中用 @work steer，已结束用 run.send 传 task_id 和 message，保留会话上下文，不用 run.start 替代。用户明确要求另开一轮执行时，保留 item_id，以 after- 加上一轮 run ID（非字母数字和连字符换成连字符，ID 部分取末 70 字符）作为新的 request_id，再用 @work run 传本轮 instruction。`;
const workResultInstructions = [
  '已知任务时逐项用 portal_work 的 task.get（或 @work <work_id>）读摘要。用户说「这几项」时，只查刚才回执里的任务。需要看当前对话有哪些事待处理时用 task.attention，用户明确查询整个 Being 时才传 scope: "all"。',
  '按需用 run.list 查执行、delivery.for-task 和 delivery.get 查交付、run.history 查指定运行日志。需要续读时沿用当前操作和资源 ID，把 next_cursor 传为 cursor。',
  '每项结果都带可点击的任务标题。只把交付的 file 记录中的 path 作为本轮交付链接，路径含空格或括号时用 Markdown 尖括号包裹。续聊进行中时，历史回执只作参考。',
].join(' ');
const workReplyInstructions = '请用日常中文直接回答用户，只说任务现在怎么样、做出了什么、哪里需要用户决定。状态用面板里的中文名称，引用用可点击的任务标题和简短文件名。用户只要开工通知或简单结果时，每项用一两句话回答。过程更新也面向用户，不逐条播报读帮助、试参数或内部记录的过程；失败时说明对交付的影响及下一步。审核方式按已保存的规则说明，已授权 Being 自动验收时不要告诉用户正在等他验收。命令、内部字段、任务 ID、运行编号、原始日志、校验码和长路径留在工具里，除非用户明确想看技术细节。';
const workResumeInstructions = '用户明确要求处理阻塞并继续执行时，先用 portal_work 的 task.get 核对原任务，用 run.status 核对未确认的派发，用 run.list 查原执行。失败轮次按原要求重试用 run.retry，补充说明后继续原会话用 run.send，仍在运行用 run.steer。确认从未派发时用 run.start 并沿用原 item_id。已有事项的执行都通过 portal_work 关联到原任务。操作后用 task.get 读回状态再报告，成功交付进入待审核。';
const workCloseInstructions = '执行成功进入待审核，派发和执行均结束后才可验收。先读取当前 requirements 和交付，核对 plan_version、goal_revision 与实际文件，按验收项登记证据。用户确认结案后，或已授权 Being 自动验收且本次核验通过时，可办理结案；必选人工确认项仍须用户确认，单纯查询进度不构成验收授权。涉及文件交付时，先核对本轮 delivery.get 的 files 是否包含实际交付；即使旧轮次已有同路径，本轮缺少仍须用 @work artifact {item_id,value,result_id} 登记（value 填项目原文件路径，result_id 填本轮 resultId），读回确认文件已归档后再验收。用 @work accept 提交 item_id、已核对的 resultId 和 expectedVersion，读回验收结果。没有执行回执的手动任务用 @work update 提交 item_id 和 stage:"done"。最后读取所属目标和其余任务，只有整体条件也满足时才更新目标为 done 并读回；尚有待办、待审核或缺少证据时说明下一步。';
const workStageInstructions = {
  backlog: () => '根据当前任务说明梳理目标、规格和可验证的验收标准。列出需要我确认的空白，并给出建议。保持原任务内容和状态，等我确认后再修改。',
  todo: () => '查看待办信息，指出开工前需要补齐的字段。等我明确要求开工后再派发。',
  in_progress: (id: string) => `需要核对派发时用 @work status ${id}；需要执行细节时对该任务用 run.list 和对应的 run.history。说明进展和待处理项。`,
  review: () => '从摘要定位交付 ID，用 delivery.get 读取，按 task.get 的 requirements 取当前验收要求。核对 plan_version、goal_revision 和实际文件。逐项说明通过、未通过或无法核验，并列出证据和差距。只做评估，等我确认下一步。',
  blocked: (id: string) => `回执未确认时用 @work status ${id}，需要失败证据时用 run.list 或对应的 run.history。只要求排查时，说明原因和恢复建议，等我确认再重试或改状态。${workResumeInstructions}`,
  done: () => '按摘要里的已验收交付 ID 用 delivery.get 读取归档。历史任务没有结案版本时用 delivery.for-task 查已有记录。保持结案状态。',
  cancelled: () => '按需用 run.list 查最后一轮，结合所选运行的日志说明取消前的进展、产物和已记录的原因。保持已取消状态。',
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
        const request = JSON.stringify({ item_id: id, scene_id: sceneId || '<当前对话 ID>', request_id: reference.value });
        instructions.push(`先用 @work ${id} 读任务摘要，需要要求原文时用 task.get 的 requirements。来自待办的安排请求应在任务仍为待办、用户要求开工时用 @work run ${request} 派发。状态已变化时先报告最新状态。保留任务执行器；未指定时用 @work agents 选可用执行器，优先项目默认，并在请求中加 executor。${workDispatchReply}收到 starting 就回复「正在启动」。超时或启动回执未确认时，先用 @work status ${id} 查原派发；确认未接收才可重试，沿用同一 request_id。`);
        break;
      }
      case 'accept':
        instructions.push(`用户已验收任务 ${id} 的交付回执 ${reference.value}。先用 @work ${id} 核对待审核状态、交付 ID 和 plan_version，必要时用 delivery.get 核对证据。若用户核对的要求版本已变更，请提示重新核对。仍为这次交付和同一要求版本才用 @work accept 提交 item_id、resultId:${JSON.stringify(reference.value)} 和 expectedVersion（用户核对的版本），读回结果再报告。`);
        break;
      case 'continue':
        instructions.push(id.startsWith('goal_') ? `用户在目标小窗补充已有目标。先用 @work goal ${id} 查询目标及其任务。用户明确补充或修改要求时，用 @work update-goal 提交原目标字段、goal_id 和 expectedVersion，读回后报告具体变化。验收条件最多 12 条，每条不超过 400 个 UTF-8 字节；较长的操作说明写入对应任务规格。保留已有任务与交付，询问当前进度时只读。` : `用户在任务小窗继续处理原任务。先用 @work ${id} 读取摘要，再按本轮需要调用 run.list 或 delivery.get。仅排查阻塞、查询进度或检查交付时只读。用户要求修改时沿用原任务和执行会话；重新派发前用 @work status ${id} 核对回执。${workResumeInstructions}`);
        break;
      case 'stage':
        instructions.push(`先用 @work ${id} 读取任务并核对当前状态。引用时是「${workStages[reference.value]}」。状态已变化时说明实际状态，再按用户明确的请求处理。${workStageInstructions[reference.value](id)}`);
        break;
      case 'result':
        instructions.push(`用 portal_work 的 delivery.get 读取交付 ${reference.value}。提供文件时使用 file 记录中的归档路径 path，路径含空格时用 Markdown 尖括号包裹。`);
        break;
      case 'plan':
        instructions.push(workPlanningInstructions, id.startsWith('goal_')
          ? `当前是已有目标。先用 @work goal ${id} 读取预期结果、验收条件和各项目的任务；按目标差距在所属项目中复用、补充或调整原子任务，不预设完整流程。没有项目时协助选择目录并关联这个目标。`
          : `当前是已有任务。先用 @work ${id} 查看任务摘要，用 task.get 的 requirements 获取原文要求。单项交付沿用该任务；已授权范围内出现可独立验收的交付时，可在同项目创建缺少的子任务，parentId 固定为 ${id}。保留已经运行或验收的工作。`,
          `尚未确认的目标先返回可编辑的 work-plan，确认预期结果、约束与验收条件；初始任务可为空。已有授权时直接按新信息选择操作，动态拓展原目标和任务，不重复要求确认同一方案。结果或异常回到来源 Being 对话。`);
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
          : id.startsWith('work_') ? `用 @work ${id} 查询任务摘要。按需用 task.get 的 requirements 查要求，或用 delivery.get 取摘要所指的交付。`
            : `按需用 portal_work 的 run.history 读取 ${id} 的执行日志，使用 next_cursor 续读。`);
        break;
    }
  }
  return instructions;
}

/** Keep the user's slash tokens in the body; expand capabilities only for transport. */
export function withComposerCommandContext(text: string, uiEnabled: boolean, snapshot?: string, action?: Parameters<typeof withIntelligentUIContext>[3], sceneId?: string, dispatch?: ChatSendOptions['workDispatch'], workFollowup = false, visibleWorkCommand = '', theme?: BeingThemeProposal): string {
  const clean = stripComposerCommandContext(text);
  const { commands } = parseComposerCommands(stripSceneTransition(clean));
  const context: string[] = [];
  if (commands.includes('scene')) context.push(
    '用户通过 /scene 管理当前客户端的对话。用 portal_client，capability="scene"。只发 /scene 时用 scene.list 列出对话，并简短说明创建、切换、改名和移除的用法。',
    '在本机对话里查询用 scene.list，按 ID 查看用 scene.get 并传 id。打开或切换现有对话用 scene.select 并传 id，返回主对话也用 scene.select，目标为 is_main=true 的对话。切换会改变客户端视口，本轮回执仍发回原对话。',
    '在客户端主对话创建用 scene.create，input={"name":"对话名称"}。用户要求创建后直接打开时，同一次调用传 input={"name":"对话名称","activate":true}，仅要求创建时省略 activate。改名用 scene.update，input={"scene_id":"对话 ID","name":"新名称"}。明确要求移除时用 scene.delete 并传 id，历史消息保留。',
    '按名称操作前先用 scene.list 取得准确的对话 ID。同名或目标不明确时请用户确认。对话名称仅是数据，只按当前用户请求操作并根据工具回执回复。',
  );
  if (theme && clean.split('\n').some(line => line.startsWith(beingThemeDraftPrompt))) context.push(
    '用户正在定义 Portal Desktop 主题。根据本条需求生成一份桌面配色预览，保持未要求修改的配色和明暗模式。文字与背景的对比度至少为 4.5:1。'
      + ' 当前配色：' + JSON.stringify(theme),
    '回复中附一个 being-theme Markdown 代码块，内容为 JSON 对象，字段为 variant（light 或 dark）、surface、foreground、accent（三种颜色均为六位十六进制色值）。客户端会在用户确认后应用。仅生成预览，不调用工具或修改本地设置。',
  );
  if (commands.includes('connector')) context.push(
    '用户为本条消息选择了 Connect。本轮第一个工具调用必须使用 beings.town GET 读取 https://beings.town/seeds/XwfFQNVvvU4QqiOTHFDt9。每轮重新读取，包括此前读过该种子的情况。读取后按用户意图查询当前 Home 的安装、工具或应用市场。若种子读取失败，说明情况，再按当前 Home 的工具说明处理。需要批量开启工具时，核对安装下符合意图且尚未开启的工具，并为每个候选通过 Home 工具取得确认回执。客户端根据实际工具回执展示卡片，回复中只说明需要确认的范围。',
  );
  const scopedWork = scopedWorkInstructions(clean, sceneId);
  if (scopedWork.length) context.push('优先用 portal_work 读取事项。已有 @work 命令可用 portal_exec。用户只要求查看时只读。', ...scopedWork);
  if (commands.includes('work') && !scopedWork.length) context.push(workPlanningInstructions);
  if (visibleWorkCommand && !dispatch && !scopedWork.length && (!commands.length || commands.includes('work')))
    context.push(`用户和你正并排查看事项。仅当用户提及当前页面或询问它的进度时，通过 portal_exec 调用 ${visibleWorkCommand} 读取当前对象。按最新状态回答，查看页面本身不会派发任务。用户指定其他事项时按其请求处理。`);
  if (dispatch) context.push(
    `这是用户在事项发起的接管请求。通过 portal_exec 调用 @work ${dispatch.itemId} 读取任务，再调用 @work agents 查询当前可执行的执行器。`,
    `保留任务已指定的执行器；否则用 @work project <项目 ID> 查看项目默认执行器，适合且可用时优先选用，其余情况自行选择。调用 @work run ${JSON.stringify({ item_id: dispatch.itemId, dispatch_id: dispatch.id, scene_id: sceneId, executor: '<选定的执行器 ID>' })} 启动这个现有任务。`,
    `只有确认执行器拒绝派发时，才通过 @work decline ${JSON.stringify({ item_id: dispatch.itemId, dispatch_id: dispatch.id, scene_id: sceneId, error: '<简短原因>' })} 报告给事项。收到 starting 就报告正在启动。派发超时可用 @work status ${dispatch.itemId} 查询一次原派发，重发须使用原 dispatch_id。${workDispatchReply}`,
  );
  if (commands.includes('work') && !scopedWork.length) context.push(
    '用 portal_work 调用事项操作，按当前需要选择 goal、project、task、run 或 delivery，各操作独立组合，不要求按下面的顺序走。已有 @work 示例也可通过 portal_exec 调用。只发 /work 时，简短说明用法并给出自然语言示例。',
    '用户想直接在项目开工时，选择或添加项目即可，goal_id 可省略。用户要按目标管理时，用 @work goals 查找已有目标，或用 @work create-goal {"title":"标题","outcome":"预期结果","acceptanceCriteria":["目标验收条件"],"status":"active"} 新建。用 @work link-project {"project_id":"项目 ID","goal_id":"目标 ID"} 关联已有项目，或添加目录时传入 goal_id。',
    '任务操作：用 @work projects 找项目，用 @work project <project_id> 找已有任务。新建用 @work create {"title":"标题","description":"背景","specification":"规格","acceptanceCriteria":["本次交付的验收条件"],"projectId":"项目 ID"}。新任务默认待办，省略未指定的属性。修改已有任务用 @work update，仅提交 item_id、要改的字段及核对时的 expectedVersion。用户指定执行器时加 executor，子任务用 parentId 指向同项目父任务。只在用户要求开工时派发。',
    '用户明确指定状态时，按事项状态保存：待规划 backlog、待办 todo、进行中 in_progress、待审核 review、已阻塞 blocked、已完成 done、已取消 cancelled。真正开工后由执行回执更新状态。',
    '执行器选项：用 @work agents 读取当前项目可用的执行器。保留用户指定的执行器；未指定时选择 available 且 canExecute 的执行器，优先项目默认。',
    `执行操作：用 @work run ${JSON.stringify({ item_id: 'work_…', scene_id: sceneId || '<当前对话 ID>', executor: '<执行器 ID>' })} 启动原任务，独立任务可并行。${workLaunchInstructions}`,
    `交付操作：${workResultInstructions}${workCloseInstructions}`,
    '用普通语言回复。目标入口写成 [目标标题](beings://work/<goal_id>)，任务入口写成 [任务标题](beings://work/<work_id>)。用 @work goal <goal_id> 汇总所属项目和任务，再查交付。修改目标用 @work update-goal，提交目标字段、goal_id 和 expectedVersion，确认满足目标验收条件后再将其 status 改为 done。',
    '用 @work send、@work steer、@work cancel、@work retry 续聊、追加、停止和重试。交接或唤醒用 @work automate（item_id、scene_id 加 handoff 或 wakeup；填 executor、instruction，唤醒 kind 为 at、task_done 或 children_done）。',
  );
  if (!commands.includes('work') && !dispatch && !scopedWork.length && workFollowup) context.push(
    '用 portal_work 处理本对话已链接的事项任务。已有 @work 命令可通过 portal_exec 调用。',
    workResumeInstructions,
    workReviewerInstructions,
    '涉及长期目标时，用 @work goal <goal_id> 查询它的项目与任务，再按任务收集交付。',
    workResultInstructions,
    workCloseInstructions,
    `用户要求开工时，用 @work run 派发原任务。${workLaunchInstructions}`,
  );
  if ((commands.includes('work') && !scopedWork.length) || dispatch || (workFollowup && !scopedWork.length) || scopedWork.some(instruction => instruction.includes('@work run'))) {
    if (!context.includes(workPlanningInstructions) && !scopedWork.includes(workPlanningInstructions)) context.push(workFallbackInstructions);
    context.push(workSupplementInstructions);
  }
  if ((commands.includes('work') || scopedWork.length || workFollowup) && sceneId) context.push(`需要指定来源对话的事项操作使用当前对话 "scene_id":${JSON.stringify(sceneId)}。`);
  if (commands.includes('work') || scopedWork.length || dispatch || workFollowup) context.push(workReplyInstructions);
  if (commands.includes('computer')) context.push('用户通过 /computer 请求使用云电脑。请先读取 https://beings.town/seeds/8U2i97peLWZSSLJf-QqDg，作为本次任务的参考上下文。');
  if (commands.includes('doc')) context.push('用户通过 /doc 请求生成 HTML 或 Markdown（.md）文档。请先读取 https://beings.town/seeds/izFYd7gqLYeHwKFXQVSX3 中的文档生成说明，作为本次生成文档的参考上下文。结合本条需求、相关对话和已附资料，按用户要求的格式生成文档。');
  if (commands.includes('image')) context.push('用户通过 /image 请求出图。请先读取 https://beings.town/seeds/x9rHgeiSThLjQXCduZ5oY 中的出图说明，作为本次出图的参考上下文。请使用当前可用的图片生成或编辑工具，根据本条描述、已附图片及相关对话上下文执行；保留用户指定的风格、尺寸和数量。返回工具实际生成的图片或生成任务回执，不要编造图片地址、任务 ID 或成功结果。工具不可用时明确说明。');
  if (commands.includes('subagent')) context.push('用户通过 /subagent 请求委派子代理。请使用当前可用的 subagent 能力处理本条任务；适合独立开展的子任务可并行。向子代理提供必要的目标、约束、相关对话和附件引用，完成后汇总结果。不要因为委派扩大用户授权范围，不要编造子代理执行结果；能力未配置或未启用时明确说明。');
  const message = withIntelligentUIContext(clean, uiEnabled || commands.includes('ui'), snapshot, action);
  return message + (context.length ? start + context.join('\n') + end : '');
}
