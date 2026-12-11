# 事项与 subagent

事项在 Town 中管理长期目标、本机项目、任务和执行会话。内置任务由 Portal subagent 执行，Codex 和 DeepSeek 任务由各自的原生执行器处理。

打开「事项」时，左侧保留 Being 主对话，右侧默认显示「目标」。事项侧栏提供「待你处理」「全部任务」「目标」「成果」「执行」和项目列表。窄屏用左上角的侧栏按钮切换页面，选定页面后侧栏自动收起。

「全部任务」默认按项目分组。点分组标题可收起或展开，点「进入项目」可查看该项目。用「筛选」按阶段、负责人、标签等条件筛选任务。在「显示」里可以修改排序、分组和显示属性，或点「保存当前视图」保留这组设置。

「目标」首页列出当前 Being 的目标。可直接点「新建目标」，也可在「更多事项操作」里点「让 Being 创建目标」。侧栏「待你处理」汇总待审核、阻塞和待答复事项。选择一条可查看详情，答复问题或请 Being 协助。侧栏操作菜单中的「工作结果」显示未读结果数。

在 Being 主对话输入 `/work 搭建 D5 渲染器官网`，创建目标卡默认显示目标名称、预期结果和最多三个已纳入步骤。点「编辑目标」可修改名称、预期结果、范围选择、执行步骤、前置依赖和验收标准。「返回简要」会显示修改后的摘要，并保留编辑进度。选「放入草稿」可在发送前补充说明，选「创建目标」会将确认后的安排发给 Being。需要立即执行时可以选择「创建后开工」。计划缺少预期结果、步骤或验收标准时，可以请 Being 补全后再确认。

发送确认方案后，目标和任务详情的「查看拆分详情与选择」会保留当时的选项、自定义答案、跳过的问题、纳入与排除的步骤，以及各步执行器和前置依赖。对话中的编排动态按实际创建、状态变化和执行回执的时间展示。点其中的任务名可以在小窗查看审核要求、阻塞原因和最新交付，直接给 Being 补充要求，或进入事项详情。待审核且已有成功交付时，可以在小窗点「验收通过」。验收绑定所看的交付回执和任务要求版本。要求变更后，在事项详情核对当前要求，仍可接受已有交付。Being 用 `@work progress` 读取当前对话的进度，面板和主对话共用事项台账。

Being 用 `goal.create` 和 `task.create` 创建时，每个对象可以指定独立的 `request_id`。同一对话重试同一请求会得到原对象 ID，更换参数返回 409。已确认的拆分使用相同拆分引用和相同创建内容时，也会复用原对象。

目标或任务创建后，主对话右上角显示一行任务进度。有阻塞或待审核任务时会优先提示。点开可看各项任务、交付和状态记录，也能直接处理任务或补充目标。按 Esc 或点面板外可收起，「隐藏本次进度」会隐藏这一轮的入口。

在已有目标或任务上，点「让 Being 编排」可在主对话规划这个对象。点「编排画布」可手动选择执行器、指令和前置步骤，确认后的草稿会带上原目标或任务与所选项目。目标画布只列所属项目，任务画布沿用任务的项目。目标页的状态分布可筛选任务，点「与 Being 一起看」会带上当前筛选条件。任务详情显示执行、审核和已配置的唤醒条件。

在左右分栏中，直接问「这个任务现在卡在哪？」时，Being 可以按右侧打开的对象查询。主对话请求携带该对象的查询入口，收起分栏或离开事项后清除。显式的任务引用优先。Being 从事项读取最新状态、子任务和依赖，提交的更改会更新已打开的面板。

从事项的「更多事项操作 → 任务编排 → 自定义任务」也可在选定项目中手动画流程。「项目规则」设置通用的执行指令、默认执行器和审核交接。画布上的执行器可直接选择。项目执行指令随执行轮次发给工作执行器，审核使用单独的审核指令。

## PR #18 功能对照

下表列出 PR #18 的设计和当前客户端的操作入口。分项验收与返工交互也参考了后续分支中的验收卡实现。[PR #18](https://github.com/d5z/portal-desktop/pull/18) · [验收卡改动](https://github.com/d5z/portal-desktop/commit/b421fed26046fd2178aaecf989cd14bedbf016d2)

| 主题 | PR #18 的设计 | 当前事项 |
| --- | --- | --- |
| 任务组织 | 区分任务的生命周期，提供列表和看板 | 七种任务状态按「计划与执行」「需要判断」「已结束」分组选择。在任务列表顶部的「显示」中切换列表和看板。目标详情中的切换入口在「更多事项操作」。任务列表和看板可按项目、搜索词和任务状态筛选。 |
| 项目与目标 | 支持独立于目录的项目、目标归属调整、定性与定量目标和进展记录 | 本机项目按目录管理，可以关联目标。目标详情展示预期结果、验收条件和所属项目的任务进度。 |
| Being 对话 | 从对话卡片确认安排、编辑详情、委派或提问，回到对话查看回执 | 创建目标卡默认显示简要，点「编辑目标」可查看和调整完整计划。任务或目标详情的「查看原消息」会定位并高亮对应的 Being 消息。仅有来源场景的旧记录可打开来源对话。 |
| 执行与交付 | 执行交接、候选交付版本、采用版本和分项证据审阅 | 在交付文件旁，按该轮要求逐项记录通过、退回或未核实，并填写依据。退回后点「起草返工意见」，原执行会话会带入该版退回项和核对依据，用户可以补充后发送。新版单独记录验收结论，旧版可在「其他执行记录」回看。执行检查点在待审核和完成后默认收起。 |
| 待判断事项 | Focus 汇总跨项目的决策、推迟项、关注项和变动 | Being 用 `@work ask` 提问。可在待判断列表或主对话任务小窗选择选项、填写答复或暂缓。「待答复」只列有开放问题的任务，暂缓后可在「已暂缓」继续处理。两处共享答复。 |
| 手动建任务 | 简要创建、展开属性、保留未完成草稿 | 标题和说明可直接填写，「更多属性」展开规格和验收标准。草稿随输入保存在本机，重新打开同一 Being 的项目、看板列或父任务创建入口即可继续。取消或成功创建会清除此草稿。 |

## 编排职责

| 层 | 职责 |
| --- | --- |
| Being 主对话 | 理解需求，决定是否需要目标，提出会影响交付的问题，选择执行器并发起调度。 |
| 事项目标和任务 | 目标记录预期结果与验收条件，任务记录步骤、执行器、前置任务、状态和交付版本。两侧引用同一条记录。 |
| 事项编排器 | 接收 Being 确认的安排，派发独立步骤，等前置验收后唤醒后续步骤，归档执行器回执和产物。 |

以 D5 官网为例，用户只说「搭建 D5 渲染器官网」。Being 可以提出页面范围与交付形式，安排制作和验收。用户可以直接采用安排，也可以在画布上改执行器或前置任务。

## 项目与任务

- 目标内可新建任务或关联已有任务。任务详情的「关联目标」可添加或移除单条关联。任务可以关联多个目标，并保留原项目和父任务。
- 在「未分配项目」右键点击事项，选「分配到项目」，或在详情中修改「所属项目」。子任务随父任务一并归入所选项目，历史交付仍可从原任务打开。也可以在 Being 主对话输入「把任务『活动清单』分配到项目『社区开放日』」。
- 进度取自任务状态。Project 统计一级任务，父任务统计直属子任务，Goal 汇总项目一级任务和直接关联任务。同一任务只计一次，已有祖先计入时其子任务不重复计入。列表仍显示各自的全部记录及数量。
- 一个目标可包含多个项目。点「添加项目目录」选择本机文件夹，也可以关联已有项目。项目按 Being 保存在客户端数据目录的 `work-projects/`。
- 项目名打开按状态分组的任务列表。已完成和已取消默认折叠。搜索会按标题、说明或标签查找并展开匹配项。从任务详情返回时会恢复列表位置。未关联目标的旧项目和任务可从「全部任务」进入。
- 任务详情显示状态、工作目录和交付。需要查看执行过程或续聊时，可从「更多事项操作 → 打开执行对话」进入，或在折叠的「执行记录」中选择历史运行。执行对话的返回按钮回到任务详情。待审核的任务可从页首或交付区验收。已启用自动接续且满足前置条件的任务会在验收后开工。
- 任务按 ledger 中的 `workdir` 归属项目，嵌套项目优先匹配最具体的目录。没有匹配目录的历史任务归入「未分配项目」，继续使用原有工作目录和权限。

在「全部任务」或项目任务页，点「显示 → 看板」。目标详情在关联任务区域提供列表和看板切换。看板默认按阶段分列，也可在任务页的「显示」中更改分组。点卡片查看任务，点列头的「＋」可按当前分组新建任务。

## Being 主对话

1. 在主对话的「添加附件和工具」中选择「事项」，会在输入框加入 `/work` 并在右侧打开任务列表。只需写想达成的结果，Being 负责拆解、选择执行器、按依赖派发和回收交付。也可以从目标或项目点「让 Being 安排」，在主对话草稿中补充需求。
2. Being 根据需求创建目标、项目关联和待办任务。明确要求开工时，Being 选择执行器并派发。回复中的任务和目标链接会定位右侧详情。从右侧发起安排、询问进度或验收时，会将对应引用放回左侧对话草稿，右侧保留当前页面。
3. 从任务详情使用 Being 操作，可以按当前状态询问进展、排查阻塞或评估交付。草稿加入对应对话，由用户确认发送。
4. 在「全部任务」或项目任务页，点右上角的「新建任务」可手动建任务。执行记录、导入和执行器连接从「更多事项操作」进入。

事项的执行会话草稿及选择在本次客户端会话中保留，切换 Being 会清空。任务及续聊关系由 Portal ledger 持久化。

## 任务状态与工作结果

- 开工后收到启动回执，任务进入「进行中」。执行成功进入「待审核」，确认验收后进入「已完成」，失败进入「已阻塞」。
- 「任务动态」展示状态变更、备注和运行结果。任务详情支持登记 HTTPS 链接和项目目录内的产物。
- 修改任务规格或验收标准会保存一个要求版本。每轮执行记录开始时的任务要求版本，以及项目有所属目标时的目标版本，成功后生成交付版本。回执链接到项目内文件时，客户端保留该轮文件副本，续聊覆盖源文件后仍可预览各版。结案时记下最新交付版本。
- 内置、Codex 和 DeepSeek 支持在对应运行允许时追加指令。未成功结束的运行可以重试。内置重试沿原任务历史，原生重试使用当前原生会话中的原始指令发起新一轮。原生权限仍由原执行器和客户端策略检查。
- 在「工作结果」展开回执后，点「与 Being 一起看」会在来源对话填入一句话和对应交付的标题链接。发送后，Being 通过 `@work result <result_id>` 读取该轮正文、版本和归档文件。
- 待办的「让 Being 安排执行」会填入安排请求。用户确认发送后，Being 检查当前状态、选择执行器并派发。任务状态在收到启动确认后更新。
- 待审核的「让 Being 评估结果」按任务验收标准评估最新交付，给出逐项结论和证据。可在收到建议后确认结案，或在原执行会话继续修改。
- 待规划可让 Being 梳理需求，进行中可查看实际进度，已阻塞可排查并建议恢复方式，已完成可总结结案交付，已取消可回顾取消前的进展。
- 在 Being 对话输入 `@` 可按标题选择事项任务。标签会随草稿保存，发送后可点击打开对应任务。
- Being 可用 `@work create` 创建待办，`@work run {"item_id":"work_…","scene_id":"<当前场景 ID>"}` 显式派发，`@work update` 修改字段，`@work note` 和 `@work artifact` 登记补充。Being 可以在派发时用可选的 `instruction` 字段补充本轮需要的目标背景或交付格式。启动较慢时先返回 `starting`，通过 `@work status <work_id>` 查询同一条派发和实际运行 ID。重复首轮派发或重发相同接管 ID 会复用原回执。通过 `@work <work_id>` 获取任务摘要，需要关联运行时再用 `run.list`。通过 `[任务标题](beings://work/<work_id>)` 打开任务。
- 任务详情的「更多事项操作 → 高级执行设置」或 Being 的 `@work automate` 可配置审核交接和自动唤醒。交接在任务进入待审核时启动审核执行器，附上上一轮结果。唤醒在待办或阻塞任务的指定时间到达、同项目指定任务完成，或所有子任务完成后发起。客户端先保存派发回执，重启后会核对并接回原运行。新版交付使用独立的审核派发记录。
- `@work automate` 接收 `item_id`、`scene_id` 以及 `handoff` 或 `wakeup`。两个规则都需要 `executor` 和 `instruction`。需要执行器先复核、最后由用户验收时，勾选「复核后由我验收」，或在任务的 `handoff` 中传 `requireHumanAcceptance: true`。复核意见会留在待审核任务中，人工验收后才会唤醒依赖任务。唤醒另需 `kind`（`at` 需 Unix 毫秒 `at`，`task_done` 需 `itemId`，`children_done` 无额外参数）。唤醒规则可用 `enabled: false` 保存为待启用，在确认开工时用同一配置提交 `enabled: true`。将某个规则设为 `null` 可移除。当前场景由 `/work` 上下文提供，Portal 已提供场景时优先使用。
- 选择已注册的项目后，可在「项目规则」设置默认执行器和审核交接。默认执行器供 Being 选择时参考，任务指定的执行器优先。默认审核在任务首次成功后触发一次，任务可覆盖或跳过该规则。

任务创建、状态修改和已读操作使用 `beings://desktop/api/work/items` 及 `/api/work/results` 资源。运行中追加与重试使用 `/api/subagent/tasks/{id}/steer` 和 `/retry`。原生结果回执依赖新构建的 Portal，需重启客户端和 Portal 以启用。

## 分享状态给其他 Being

1. 在任务详情或任务右键菜单选择「分享状态给其他 Being」。
2. 从 Town 通讯录选择收件人，或输入完整 Town ID。正文预填任务标题、当前状态和最近交付版本，可补充说明。
3. 点「准备私信」，在自己的 Being 对话核对收件人和正文后发送。此操作用于通知进度，任务负责人和执行保持原样。

## 对话与执行过程

新建与续聊共用主聊天的 `RichComposer`：Enter 发送，Shift+Enter 换行。用户消息使用主聊天的蓝色，子智能体回复使用中性底色。运行时的公开说明与工具调用全部放在默认折叠的 **思考中** 内，展开后可查看工具参数和结果；完成后的最终回复显示在折叠区外。执行区域复用主聊天 `ChatActivity` 和样式，正文沿用共享 `cleanContent` 清理 DSML 等协议标记。

Portal 记录并合并可见 `text_delta`，忽略模型私有 thinking；客户端订阅节流刷新。界面“思考中”是执行状态入口，其中的文字是公开输出，不代表暴露私有推理。

## Being 与任务上下文

确认编排方案后，Being 可以在 `@work create` 或 `@work update` 中同时提交 `splitRef` 和 `quote`，摘录本任务的交付要求。事项在保存时逐字核对当前对话的方案正文，任务详情和要求版本会保留这段「确认方案原文」。Being 补充的执行说明写入任务规格。

通过事项重新派发时，新执行会话读取当前任务的要求和方案原文。剩余指令空间用于本任务的上轮回执摘要、最近交付的文件路径、最近三条备注和五个登记产物。更换执行器后仍使用同一任务和交付记录。自动审核及依赖唤醒继续使用对应交付和触发记录。

- `/work` 使用现有斜杠指令机制：编辑器显示指令标签，仅在发送时展开客户端能力说明；底层复用 `portal_exec` 的 `@work` 命令。
- 在主对话说 `/work 请在 Project-A 生成一份可筛选的活动议程 HTML，建好任务后直接开始`。Being 安排执行器，拿到启动回执就回复派发状态和任务标题链接，事项在后台继续执行。随后在同一主对话问「刚才的议程页做好了吗？把文件发给我」，即可查询结果。点任务标题可打开详情，也可从执行记录继续修改，再回到同一主对话问「把最新版发给我」。这些追问可直接用自然语言。
- 派发回合只确认启动。若执行器仍在启动，Being 报告当前状态。若启动确认超时，Being 可通过 `@work status <work_id>` 核对原派发。查询回合通过 `@work results <work_id> [<work_id> ...]` 一次读取这些任务在当前场景的最新回执和任务状态。直接调用 `@work results` 则获取当前场景的近期回执。
- 内置通道未接收派发时，Portal 将原派发键锁定后开放重试。在原执行存在时返回它的回执，证据不足时保留「未确认」。
- `@work goals` 列出当前 Being 的事项目标，`@work goal <goal_id>` 读取目标、关联项目及去重后的任务 `tasks`。任务的 `goalIds` 列出直接关联，`goal` 仍是任务要求文本。执行与审核沿用 Project 所属目标的版本。`@work create-goal` 和 `@work update-goal` 管理目标，`@work link-project` 关联已经添加的项目。Being 可以用 `[目标标题](beings://work/<goal_id>)` 链接到目标。
- `@work add-project` 接受目录绝对路径 `directory` 和可选的 `goal_id`。加 `create_directory: true` 可创建目录并登记项目，父目录须已存在。已有无目录项目用 `@work attach-directory {"project_id":"…","directory":"<绝对路径>"}`，同样支持创建。对明确指定的目录，「始终允许」直接处理，「每次询问」先展示实际路径供确认。省略路径和项目名时仍打开目录选择器。
- `@work projects` 列出项目及目录；`@work project <project_id>` 读取项目和对应任务。当前事项项目也包含在客户端场景上下文中。
- `@work <task_id>` 读取完整会话：从首轮或任意续聊 ID 均可读取首轮及所有后续轮次，保留用户补充、公开回复、工具参数、结果和错误。原生会话附其接口公开的对话记录（不包含运行时注入的配置提示）。超过 12000 字符时返回固定快照的 JSON 文本分页，按 offset 拼接 content，并跟随 next 读取至 null；无最近六轮或单条截断。每个快照保留 10 分钟、最多保留 8 个，过期明确报错并要求重读。重启后可重新读取原生持久历史。
- `portal_subagent_control` 新增 `action: "continue"`，参数为 `task_id` 和 `message`。Being 和事项页面使用同一续聊实现。
- 续聊继承原任务 scene、session、工作目录和现有权限；执行器接受续聊后，关联任务回到「进行中」，本轮成功后进入「待审核」，失败进入「已阻塞」，取消进入「已取消」。保留原来的 `steer`、`follow_up` 和 `cancel` 行为。
- 事项续聊发送本轮填写的消息和附件，Being 可以在 `@work send` 的 `message` 字段中明确补充本轮信息。事项记录发送时关联的任务要求和目标版本。重试一次失败的执行沿用该次指令和版本。派发或交付还未确认时，结案请求会被拒绝。
- 每轮关联 `parent_task_id` 与 `user_message`，在启动任务时与 ledger 一起写入，不根据相同 session 名称把无关任务合并。
- 对于无持久会话的运行模式，显式携带任务说明与各轮最后回复，历史预算为 44000 字节，较早内容可能截断。工具明细仍可在事项查看，文件继续保留在原工作目录。完成通知继续走原 Heart callback。

## Being 主对话的事项操作

Being 优先使用 Portal 的 `portal_work` 调用已连接桌面客户端的事项能力。传 `{}` 查看命令组，传 `{"operation":"task"}` 查看任务操作及用途，传 `{"operation":"task.get.help"}` 查看单项用途、参数和示例。这三种用法都只读帮助。

用 `{"operation":"task.get","id":"work_…"}` 读取任务摘要。需要验收要求时，把资源 ID 和其他参数一起放进 `input`，例如 `{"operation":"task.get","input":{"item_id":"work_…","section":"requirements"}}`。只支持扁平参数的调用方可用 `input_json` 传 JSON 字符串。每次任选 `id`、`input` 或 `input_json` 一种。旧的 `portal_client` 调用可继续传 `capability:"work"`。

已知任务 ID 时先读 `task.get`。摘要包含任务阶段、最近执行、交付和待处理原因。查本轮哪些任务需要处理时用 `task.attention` 或 `task.list`，默认取当前对话，显式传 `scope: "all"` 可扩大范围。需要实际证据时，用 `run.list` 查执行和失败原因，`delivery.for-task`、`delivery.get` 查交付与文件索引，`run.history` 读取指定执行的日志。外部执行器有多轮时，沿用 `run.list` 返回的 `turn_id` 定位那一轮。查原文要求可给 `task.get` 传 `section: "requirements"`，查直接子任务传 `section: "children"`。

分页读取返回 `{entries, next_cursor}`，每页完整 JSON 最多 8 KiB（UTF-8）。续读时保留操作及资源 ID，将 `next_cursor` 传给 `cursor`。日志和交付正文以带 `field`、`part` 的文本记录返回，可按序拼接。

派发已有事项用 `run.start`。有目录的项目沿用该目录和项目规则。独立任务和无目录项目使用应用数据下为该 Being 和任务分配的持久工作目录，首次执行时创建。续聊和重试沿用原执行目录。`item_id` 和 `scene_id` 都放在该操作的 JSON 参数中。`scene_id` 指向当前客户端对话，执行结果会回到这条对话。Portal 随工具调用提供场景时会优先使用；没有提供时，从当前客户端对话上下文取场景 ID 并显式传入。`@work run`、CLI 和 MCP 的规则相同。

在 `portal_exec` 里也可以使用命令行形式。Portal 在当前场景中处理以下命令并返回 JSON。已发布的 `@work` 命令和旧回执继续可用。

```text
heart-portal work --help
heart-portal work task --help
heart-portal work task update --help
heart-portal work project list
heart-portal work project add --input {"directory":"<绝对路径>","create_directory":true}
heart-portal work project attach-directory --input {"project_id":"…","directory":"<绝对路径>"}
heart-portal work task get <item_id>
heart-portal work task create --input {"title":"写交付说明","goalIds":["goal_…"]}
heart-portal work task link-goal --input {"item_id":"work_…","goalId":"goal_…","add":true}
heart-portal work run start --help
heart-portal work run start --input {"item_id":"…","scene_id":"<当前场景 ID>","request_id":"first-run"}
heart-portal work delivery for-task <item_id>
```

派发时可用 `fallback_executor` 指定一个备用执行器。Being 先用 `@work agents` 或 `run executors` 查连接和执行权限，再按用户授权选择。主执行器不可用或明确因服务额度、连接、模型不可用失败时，Work 使用相同任务和来源对话切换一次，保留原运行记录。派发未确认时，先等待原回执，以免重复执行。每个任务的本地运行预算、人工取消和业务失败沿用现有处理。

这些命令由 Portal 工具入口处理，本机终端的 Portal 二进制暂未注册 `work` 子命令。任务、目标、附件和执行记录都使用当前 Being 的数据。旧版上下文快照仍按返回的 `next` 续读。页面从 `beings://desktop` 请求业务资源，主对话通过已认证的桌面命令通道调用同一业务处理函数。新增能力时，Portal 只负责能力注册、场景和权限；命令和参数由能力提供方声明。

| 目的 | 主对话命令 |
| --- | --- |
| 计划、目标与项目 | `plan`、`goals`、`goal`、`create-goal`、`update-goal`、`delete-goal`、`projects`、`project`、`add-project`、`rename-project`、`link-project`、`project-rules`、`delete-project` |
| 管理任务和看板 | `items`、`item`、`create`、`update`、`link-goal`、`assign`、`move`、`order`、`delete`、`note`、`contacts`、`share` |
| 编排和执行 | `agents`、`connections`、`models`、`connect-agent`、`set-agent`、`automate`、`dispatch`、`run`、`status`、`decline`、`start`、`send`、`steer`、`retry`、`cancel` |
| 跟进、审核与交付 | `progress`、`attention`、`blockers`、`resolve-blocker`、`result`、`results`、`result-page`、`mark-read`、`accept`、`artifact`、`recent-artifacts`、`file-diff`、`file-copy`、`delivery-file`、`reveal-file` |
| 执行会话与同步范围 | `sessions`、`<task_id>`、`open-codex`、`session-visibility`、`imports`、`change-imports`、`set-imports` |
| 向执行器提供附件 | `start-with-files`、`send-with-files`、`steer-with-files` 打开文件选择器，使用当前执行器支持的附件类型和发送方式 |

例如，`@work update-goal {"goal_id":"…","status":"done"}` 只改变目标状态。`@work change-imports {"add":{"projectIds":[],"taskIds":["agent_codex_…"]}}` 将指定会话加入现有选择。`@work share {"item_id":"work_…"}` 返回与页面相同的状态摘要和链接，主对话可按用户要求准备 Town 私信。对有待验收交付的任务，使用 `accept` 提交核对过的回执和任务要求版本。编辑状态、排序和批量移动无法替代交付验收，结案冲突返回 409。普通待办可以直接标为已完成。

主对话中的删除任务操作遵循电脑操作权限。「每次询问」会显示任务供确认，「始终允许」会直接执行新发起的删除。更改执行器连接或导入范围、查看本机可导入记录，以及处理需要用户决定的阻塞，会在客户端显示操作和对象供确认。取消后返回 `{"cancelled":true}`。选择附件时由用户选定实际文件。

Goal 和 Project 的读取返回 `progress`，`task get` 返回 `subtask_progress`，插件任务详情返回 `subtaskProgress`。其中 `total` 包含已取消，`denominator` 是 `completed + remaining`。分母为 0 时界面省略完成率；任务列表和关联列表保留各自的原始数量。

### Being 的基础操作

`portal_work` 和 `heart-portal work` 通过同一个已鉴权的桌面通道调用事项接口。先传 `{}` 读取命令组，传 `operation: "project.rename.help"` 等查询准确参数。重名对象先读取列表，选定原 ID 后再提交修改。

| 对象 | 查询 | 创建 | 编辑 | 组织 | 状态 | 删除 |
| --- | --- | --- | --- | --- | --- | --- |
| Goal | 已有 `goal.list`、`goal.get` | 已有 `goal.create`，只需标题 | 已有 `goal.update`，按字段和版本更新 | 已有 `goal.get` 的 Project、Task 关联读取 | 已有 `goal.update`，`done` 结项、`active` 重开 | 补齐 `goal.delete`，客户端确认，默认保留工作 |
| Project | 已有 `project.list`、`project.get` | 已有 `project.add`，名称即可创建无目录项目 | 补齐 `project.rename` 和可发现的 `project.rules`，规则按字段更新 | 已有 `project.link`，传空 `goal_id` 解除，支持 `expectedGoalId` | 沿用项目模型 | 补齐 `project.delete`，客户端确认，默认保留工作 |
| Task | 已有 `task.list`、`task.get`，补齐原记录 `task.detail` | 已有 `task.create`，支持独立或项目内创建 | 已有 `task.update`，保留已有版本校验 | 已有 `task.update`、`task.link-goal`，可修改合法的项目、目标和父任务关系 | 已有 `task.update`，普通任务用 `done` 完成、`todo` 重开。待验收交付走 `delivery.accept` | 已有 `task.delete`，沿用电脑权限及任务删除保护 |
| Subtask | 补齐 `task.get` 的 `section:"subtasks"`，按 `next_cursor` 续读，摘要包含 `parent_id` | 已有 `task.create`，传 `parentId` 和父任务所在的 `projectId` | 已有 `task.update` | 已有 `task.update`，`parentId:""` 解除父级 | 同 Task | 同 Task，存留子任务移到上一级 |

```jsonl
{"operation":"project.rename","input":{"project_id":"proj_…","name":"新显示名称"}}
{"operation":"task.get","input":{"item_id":"work_…","section":"subtasks"}}
{"operation":"goal.delete","input":{"goal_id":"goal_…"}}
{"operation":"project.delete","input":{"project_id":"proj_…","deleteTasks":true}}
```

级联删除须来自用户的明确要求。目标的 `deleteProjects:true` 会一并删除该目标所属的项目及其事项任务。项目的 `deleteTasks:true` 会一并删除该项目下的事项任务。两项均通过原 DELETE 接口的 query 参数执行。默认删除保留原生会话、历史和文件。Grove 事项插件沿用按操作授权的接口。插件未开放删除和项目重命名，由桌面或 Being 的相应入口处理。

本轮验证覆盖隔离 Electron、从仓库构建的 Heart Portal 和本地 MCP 调用链。生产 Heart、线上模型自然语言选工具、已安装客户端及 Windows 实测未运行。

## 网络与运行时

页面业务请求使用以下可在 DevTools Network 查看路径：

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `beings://desktop/api/work/imports` | 外部项目/会话候选清单、执行器连接状态及当前导入选择 |
| POST | `beings://desktop/api/work/imports` | 正文 `{ "projectIds": [], "taskIds": [] }`，保存当前 Being 的导入选择；不会改写或删除原生历史 |
| PATCH | `beings://desktop/api/work/imports` | 在同一写事务内添加或移除指定的项目与会话，正文包含 `add` 或 `remove`，每组使用 `projectIds` 和 `taskIds` |
| GET | `beings://desktop/api/work/attention` | 当前 Being 的跨项目待处理清单；主对话通过 `@work attention` 读取同一资源 |
| PATCH | `beings://desktop/api/work/items/{item_id}` | 仅提交需要修改的任务字段，可带 `expectedVersion`。主进程在写事务内合并最新记录 |
| POST | `beings://desktop/api/work/items/{item_id}/acceptance` | 提交 `resultId` 和当前要求的 `expectedVersion`。跨版本复核通过后还须提交交付原要求版本 `deliveryPlanVersion`。Being 使用 `@work accept` 并加上 `item_id`。成功返回验收回执，版本、状态或交付冲突返回 409 |
| GET / POST | `beings://desktop/api/work/goals` | 查询或创建当前 Being 的事项目标 |
| GET / PATCH / DELETE | `beings://desktop/api/work/goals/{goal_id}` | 读取、编辑或删除目标。默认保留工作，级联用 `deleteProjects=true` |
| PATCH | `beings://desktop/api/work/items/{item_id}/goals` | 提交 `goalId` 与布尔值 `add`，关联或解除关联一条目标 |
| GET | `beings://desktop/api/contacts` | 读取 Town 公共通讯录供指派选择 |
| PATCH | `beings://desktop/api/work/items/{item_id}/assignee` | 保存或移除收件 Being |
| GET | `beings://desktop/api/subagent/projects` | 当前 Being 的本机项目目录 |
| POST | `beings://desktop/api/subagent/projects` | 正文为 `{ "directory": "绝对目录" }`，可加 `goalId`，校验目录后注册项目 |
| PATCH / DELETE | `beings://desktop/api/subagent/projects/{project_id}` | 修改名称（仅传 `{ name }`）、所属目标或执行规则。删除默认保留任务，级联用 `deleteTasks=true` |
| POST | `beings://desktop/api/work/items/{item_id}/runs` | 按任务要求启动执行，使用当前 `scene_id`，可传 `executor` 和 `request_id` |
| POST | `beings://desktop/api/work/items/{item_id}/run-groups` | 保存父事项下的派发批次并启动选定的子任务 |
| GET / POST | `beings://desktop/api/work/items/{item_id}/run-groups/{request_id}` | GET 查询批次成员和状态，POST 使用来源 `scene_id` 继续未派发的子任务 |
| GET / POST / PATCH | `beings://desktop/api/work/items/{item_id}/dispatch` | 查原派发、创建接管请求或记录对话接收及派发失败 |
| GET | `beings://desktop/api/subagent/tasks` | 现有 ledger 快照与可用状态 |
| POST | `beings://desktop/api/subagent/tasks` | 创建独立任务，正文包含 `brief`、`workdir`、`scene_id`，可选 `executor`、`modelSelection`。内置 Subagent 支持可选 `attachments` |
| GET | `beings://desktop/api/subagent/tasks/{task_id}` | 现有脱敏执行记录 |
| POST | `beings://desktop/api/subagent/tasks/{task_id}/messages` | 正文包含 `message`，内置 Subagent 支持可选 `attachments` |
| POST | `beings://desktop/api/subagent/tasks/{task_id}/cancel` | 停止执行 |

写请求保留 Portal HTTP 路径、状态码、Content-Type 和错误正文。主进程检查当前 Being、可见任务、运行时 PID 与启动 nonce，只连接选定 Portal 的 loopback API；真实访问凭据只在主进程与 Portal 之间传递。Portal API 再调用原 ToolHost 与 SubagentManager，子工具权限和回调保持原有机制。

内置 Subagent 的附图由 stdio 传输处理，单条消息的图片合计上限为 10 MB。运行中的内置任务可以在该轮结束后通过续聊发送附图。

此改动包含 `heart-portal` 子模块源码。更新后需要使用新构建的 Portal，并重启客户端/Portal。旧引擎仍可读取任务，但续聊请求会返回 503，提示更新或重启。

## 验证

- `npm run typecheck`、`npm test` 和 `npm run lint:styles`。
- `node tests/work-electron.mjs` 使用真实 Electron 壳和 beings 协议，验证项目、待办、拖拽开工、超时恢复、续聊、草稿和结果。执行器和目录选择使用隔离夹具。
- `npm run test:work-journey` 从主对话创建旧书交换会目标，跟踪四项任务，检查退回返工、离线手机预览，以及指南验收后自动开工的志愿者交接清单。九个检查点的截图、时间和结项记录保存在 `test-results/work/book-exchange/`。
- `npm run test:work-plugin` 用同一份事项数据对照内置事项与 [Grove 事项示例](../plugins/work-example) 的四个页面，并验证变更刷新和 DevTools Network 响应。
- `npm run test:work-plugin-journey` 通过示例插件创建并派发任务，用 `@work` 更新任务要求、派发新版，用内置事项验收自动唤醒的后续任务。测试核对实际业务请求、两类过期验收冲突和归档交付。
- `npm run test:work-plugin-install` 使用打包客户端验证官方事项示例的新装、取消更新、同 ID 升级、配置保留、启停和内置事项回退。可用 `PORTAL_DESKTOP_EXECUTABLE` 指定构建的客户端。
- `npm run test:work-takeover` 在 Electron 中验证事项入口、`/work`、聊天任务和交付链接、分栏上下文、来源消息定位、归档 HTML 预览、原生会话导入，以及停用插件后的同页回退。
- `npm run test:chat-sessions` 验证主对话的场景草稿、队列和任务入口。
- `cargo test --manifest-path heart-portal/Cargo.toml --locked -p heart-portal subagent::` 覆盖上下文祖先链、重启恢复、鉴权、stdio 子进程和完成回调。模型输出使用本地夹具。
- 项目运行测试覆盖默认工作区之外的注册目录、未注册目录和符号链接拒绝、首次执行与重启后续聊的真实 cwd，以及 Being 完成回调。
- UI 截图与 Network 记录位于 `test-results/work/`。

## 目标到交付的验收用例

1. 从事项点击「去主对话创建」，请 Being 新建「社区市集志愿者工具」目标，验收条件是手机能离线查展位。添加一个空的项目目录，确认它出现在该目标下。
2. 在项目列表点「让 Being 安排」。在预填的主对话草稿后说明要建「市集展位导航页」，使用内置 Subagent。要求交付单文件 HTML，包含展位搜索、分类组合筛选、实时计数和空态。确认这一轮只创建待办。
3. 在同一个 Being 对话说「可以开工了」。确认先收到状态和可点击的任务入口。打开入口核对所属目标和运行状态，再回主对话另问首版结果。
4. 更新目标的验收条件。在同一个事项执行会话里要求调整 HTML 的「清除筛选」交互。确认任务重新进入进行中，新版完成后回到待审核。
5. 在同一个 Being 对话索取最新归档并打开 HTML，实测搜索、分类和一键清除。确认任务详情保留首版、复验版及各自的目标版本，再安排结案并核对目标进度。

## 原生执行器与会话导入

`desktop/main/agent-bridge/` 提供注册表及独立适配器：Codex 使用 CLI app-server 的 project/thread/turn 协议；DeepSeek 直接连接其原生桌面宿主；内置任务仍使用 Portal 已有运行时。DeepSeek 不经过 Codex 委派。原生 session ID 不复制、不改写，事项仅加执行器命名空间，并把同目录项目合并展示。

- `@work agents` 查看执行器的连接和可执行状态。用 `@work start` 或 `run.start-session` 创建独立会话。省略 `workdir` 时应用分配独立工作目录，显式传入时使用已授权的绝对路径。需要任务列表、目标关联和交付版本时，使用 `@work create` 和 `@work run`。
- 新会话选择执行器；已有会话保持其原生执行器。执行记录可以按项目查看，历史轮次与工具活动复用主对话的折叠执行组件。
- Renderer 的外部执行操作使用原生资源路径：`beings://codex/project/create`、`thread/start`、`thread/resume`、`turn/start`、`turn/interrupt`；`beings://deepseek/api/workspace/create`、`session/create`、`commands/execute`（仅权限同步）、`session/prompt`、`session/cancel`。请求体保留原生协议；主进程管理凭据，保留 HTTP 状态及原始错误正文。事项聚合读取沿用本地任务 API。
- Codex 优先通过本机私有 control socket 连接共享 App Server。同一 App Server 上的 Codex 客户端会收到新会话及项目事件。独立 App Server 创建的会话也会保存到 Codex 本机历史，可以在事项会话菜单点「在 Codex 打开」加载同一个会话 ID。完成后解除订阅，续聊时恢复原会话并应用当前客户端权限。
- 对尚未提供项目接口的 Codex CLI，事项按会话的工作目录归组，仍使用原生会话 ID 读取历史与续聊。Windows 同一目录的大小写、分隔符和扩展路径表示共用一个项目，已登记的本地项目优先保留。
- DeepSeek 的“连接”安装一个只有发现职责的 Cordis 插件到 `DSH_HOME/town-bridge`，在 desktop profile 的 `cordis.patch.yml` 中追加 `town-work-discovery`。重启 Harness 后，它以 0600 文件发布当前宿主的官方本机认证 URL；Town 交换为主进程内 cookie。业务仍走官方 session/workspace API，不直接改写原生会话文件。关闭原生宿主会断开连接。
- 事项展开时定时刷新。外部启动要求启用命令执行和完整访问权限，续聊前重新应用当前设置。客户端设为「每次询问」时，额外执行器只同步历史，执行交给内置 Subagent。
- 事项启动的 Codex 与 DeepSeek Harness 会话在工作区沙箱中执行。当执行器申请额外权限时，Being 主窗口会弹出该执行器的确认框，展示请求详情。允许或拒绝会答复原来的调用。Codex 明确申请本轮权限时，按钮会标明「允许本轮」。内置 Subagent 的逐次工具审批共用同一弹窗队列。
- 事项收到额度耗尽、执行失败、超时、中断或明确的派发失败回执时，Being 主窗口会显示任务、执行器和阻塞原因。可以补充说明后重试、放弃或忽略。待处理决定按 Being 保存在本机，重启后可继续处理。执行器直接提交出错且运行状态仍需核对时，弹窗保留返回事项检查记录的入口。

- 事项根据执行器声明的能力显示附件和模型入口。内置 Subagent 在新建独立会话或上一轮结束后支持图片，Portal 将 `{ name, mediaType, data }` 格式的 Base64 图片传给内置执行进程。Codex 使用 `turn/start` 或 `turn/steer` 的图片输入；DeepSeek Harness 通过 `session/uploadFileBinary` 上传图片或文件，由 `session/prompt` 携带上传回执。
- 「导入 / 同步」可按执行器和项目勾选外部历史会话，选择按 Being 保存。导入的会话可从任务菜单或执行记录的「更多事项操作」中删除，原始会话和文件会保留，也可重新导入。事项创建的原生会话自动保留，清空历史导入选择后仍可在事项中打开。
- 「设置 → 执行器连接」集中诊断本机 Subagent、Codex、DeepSeek Harness 和 Antigravity CLI，展示已检测到的运行时与版本。缺少 Codex 或 Antigravity CLI 时，可在支持的平台一键安装到客户端管理目录，或复制官方安装命令。DeepSeek 使用官方桌面版，并通过连接组件接入其原生宿主。外部执行权限可独立开关，已接入的历史与停止操作继续可用。
- 连接操作使用 `GET beings://desktop/api/work/agents` 诊断，`PATCH beings://desktop/api/work/agents/{id}` 保存执行权限，`POST beings://desktop/api/work/agents/{id}/install` 安装，以及 `POST beings://desktop/api/work/agents/deepseek/connect` 配置原生连接。安装来源由主进程固定，Antigravity CLI 使用 Google 发布清单的 SHA-512 校验。登录复用各 CLI 或宿主已有的账号，首次登录可以复制包含实际 CLI 路径的命令。

### 执行器架构

| 层 | 职责 |
| --- | --- |
| 事项 | 展示任务、会话和附件，根据 `WorkAgentDescriptor.capabilities` 提供操作。客户端和 Being 的选文件命令通过 `workSessionTransport` 提交启动、续聊、追加和停止操作。 |
| 客户端主进程 | `AgentBridge` 注册并选择 `AgentAdapter`，隔离单个执行器的发现故障。`WorkNetwork` 转发 DevTools 可见的原生请求，并通过 `AgentNativeLifecycle` 接收会话创建和开工回执。 |
| 执行器适配器 | 使用 `AgentAdapter` 实现项目和会话发现、历史、启动、追加和取消。通过 `WorkExecutorTransport` 提交原生请求并把附件投影为事项能展示的类型。 |

CodexHost 将适配器工厂、CLI 发现、安装状态和会话协议分开。其 Antigravity 适配器用 ACP 开启、恢复、提交和取消会话。Town 由主进程注册执行器，通过 Codex App Server、DeepSeek 原生宿主和 Antigravity CLI 的结构化标准输入输出执行任务。Codex 与 DeepSeek 保留原生 Network 路径，Antigravity CLI 由事项本地任务接口管理，执行器 ID 为 `agv`。 [适配器工厂](https://github.com/BytePioneer-AI/codex-host/blob/d2275098d9a38493f23936149d017ded77e568d9/packages/harness-adapter/src/plugin.ts) · [安装管理](https://github.com/BytePioneer-AI/codex-host/blob/d2275098d9a38493f23936149d017ded77e568d9/packages/harness-discovery/src/installer.ts) · [Antigravity ACP 调用](https://github.com/BytePioneer-AI/codex-host/blob/d2275098d9a38493f23936149d017ded77e568d9/packages/adapters/antigravity/src/acp-transport.ts)

### 并行协作

- 在同一项目内把可独立开工的工作登记为同一个父事项的直接子任务。Being 用 `portal_work run.parallel` 提交子任务列表，主进程先保存派发记录，再并行调用现有启动事务。每项分别记录执行器、原生会话和交付，可用原 `request_id` 与参数重试，已启动的任务沿用原会话。
- `portal_work run.group` 和父事项的「并行协作」查看同一批运行，按子任务核对状态、输出和交付。查询可短暂等待，遇到待答复问题时会先返回。原生执行器的完成回执提示来源 Being 读取整组；执行回执与事项验收分别记录，原有审核交接和依赖唤醒规则可以继续使用。
- 客户端重启后，已经记录但尚未派发的子任务显示「待恢复派发」。在父事项点击「继续未派发任务」，或由来源 Being 用 `run.resume-group` 提交原父事项和请求 ID。已取得启动回执的成员沿用原运行。
- 已启动的 Codex 会话在客户端重启后可能失去最终回执。客户端会核对原会话的执行状态；若其他进程仍占用会话，批次显示「执行状态待核对」。确认中断后保留原会话和中断记录，可在原会话续聊核对已有产物。中断后在原会话核对成功的交付会显示在批次中，已成功交付的成员保留当时的回执。
- 保存前置任务或调整父子关系时，若形成循环，接口返回 409 并列出循环涉及的任务。
- 设置独立 Git 工作树的子任务使用各自的目录。需要读取未合并产物时，按已有事项依赖和工作目录规则安排后续交接。 [CodexHost 委派协调器](https://github.com/BytePioneer-AI/codex-host/blob/d2275098d9a38493f23936149d017ded77e568d9/packages/host-runtime/src/harness-delegation-coordinator.ts)
