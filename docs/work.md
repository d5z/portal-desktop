# Work 与 subagent

Work 在 Town 中管理长期目标、本机项目、任务和执行会话。内置任务由 Portal subagent 执行，Codex 和 DeepSeek 任务由各自的原生执行器处理。

Work 默认打开「全部任务」看板。顶栏显示当前位置，左侧按钮开合工作侧栏。侧栏按收件箱、视图和项目组织，宽窗口可拖动调整宽度，窄窗口覆盖展开，可按 Escape 关闭。卡片可打开任务或拖到其他状态列。从任务返回会回到打开它的列表，包括工作结果。

## 长期目标

- 目标说的是为什么做、什么算成了，项目说的是在哪个目录里做，两者互不依赖。任务自己记着所属目标（`goalId`，空串是不属于任何目标），和它在不在项目里无关：调研类目标下的任务可以没有项目，工作目录设为「不需要目录」。子任务和父任务属于同一个目标；改父任务的目标，它下面没结束的子任务跟着改。
- 在 Work 的「目标」视图创建目标，填写预期结果和验收条件。Work 首页是同一份任务的两种看法，在右上角切换，选了哪种会记住：「按进度」把任务分成等你、正在做、刚做完三组，只列任务；「按目标」每个在做的目标一组，下面还没有任务时也有，不属于任何目标的任务在「没归到目标」一组。在「按目标」里用目标下面的「在这件事下加一项」在它下面派任务；已有的任务在任务页用「归到一个目标…」归进去，已经在目标下的用「换目标…」换一个或移出目标。
- 项目可以带一个默认目标：在这个目录里新建的任务没说目标时，就归到它下面；任务明说了目标（包括明说不要）以任务说的为准。在目标详情添加项目目录或关联已有项目，就是把它设为这个目录的默认目标，并把目录里没结束、还不属于任何目标的任务归进来，已经在别的目标下的任务不动。默认目标可以随时改。
- 在目标详情可以查看这个目标下的任务（按所在目录分组，没有目录的单列）和进度。目标及其版本用于 Work 的任务关联和交付记录。手动派发只发送当前任务填写的内容，包括标题、描述和显式填写的规格或验收条件。
- 目标做完要写一句结论：成了什么，或者查明了什么。在目标详情点「标记完成」填写；没有结论不能标记完成。结论显示在目标详情最上面，它的第一句也显示在首页「按目标」最后一组「做完的目标」的目标行上；这个目标下刚做完的任务，点这一行左侧的三角就地展开。做完的目标不再接收新任务；「重新打开」后结论留在历史版本里，当前结论清空。

## 项目目录

- 点击「项目」旁的 **＋**，用本机文件夹选择器添加项目目录。默认使用文件夹名称，重复添加同一目录会打开已有项目。项目按 Being 保存于客户端数据目录的 `work-projects/`，重启后恢复。
- 项目名打开对应看板，项目左侧箭头展开或收起任务树。展开时显示前 5 条并保留当前任务，也可查看其余记录。点击任务进入详情，点击会话打开完整对话。同一会话的续聊会合并。
- 项目旁的 **＋** 打开预选该项目的新建任务表单。**让 Being 安排** 打开 Being 主对话，并准备该项目的上下文草稿。
- 任务按 ledger 中实际的 `workdir` 归属项目；嵌套项目优先匹配最具体的目录。没有匹配项目的历史任务保留在 **未分配项目**，不会迁移文件或改写历史工作目录。
- 默认 Being 工作目录之外的项目，通过已有受认证客户端通道检查是否由用户添加。检查真实路径，符号链接不能借项目目录越界。任务的文件工具、命令工具使用该项目作为工作根目录，并沿用现有权限模式；续聊保持原目录。
- **全部任务** 显示所有项目的任务。选择项目后可继续按状态、执行器或搜索词过滤。

## 使用流程

1. 在 Being 主对话输入 `/work` 并说出要做的工作。可以直接在已有项目建任务，也可以先建立长期目标再关联项目。添加项目时通过客户端文件夹选择器确认目录。用 `@work create` 创建任务，明确要求执行时再用 `@work run` 派发。
2. 在 **Work 工作** 顶栏、项目旁或看板列头点新建任务。项目和列头入口会预填项目或状态。输入标题即可创建，项目和执行器可稍后分配。
3. 从项目列表或看板打开已有执行会话的任务，可以直接追加要求、停止执行或续聊。通过顶栏的任务详情入口或右键菜单的「查看任务详情」查看要求版本、子任务和交付记录。尚未执行的任务从列表进入详情，可编辑并开始执行。
4. 在「全部任务」点 **让 Being 安排**，当前对话会预填 `/work 帮我创建一个任务：`，补充需求后即可发送。任务详情、任务右键菜单和关联会话的 Being 操作随任务状态变化，填入一句话和 `@任务标题`，由你确认发送。
5. 需要直接执行时，从项目看板或目标下的项目点「新建执行会话」，选择执行器并发送第一条消息。会话绑定当前对话场景和项目目录。

Work 草稿、选择及筛选在本次客户端会话中保留；切换 Being 时清空，防止串用。任务及续聊关系由 Portal ledger 持久化。沿用现有 ledger 保留策略（最多 200 个已结束任务），不承诺永久历史。

## 任务看板与工作结果

- 待办任务可拖到「进行中」直接启动，也可以在任务详情点击「开始执行」。执行成功进入「待审核」，侧栏显示审核图标。确认结案后进入「已完成」，侧栏显示勾选图标。执行失败进入「已阻塞」。
- 任务详情将状态变更、备注和运行结果放在「任务动态」，执行与自动化控件在属性区。结果可打开具体执行轮次。产物支持 HTTPS 链接与项目目录内文件。
- 修改任务规格或验收标准会保存一个要求版本。每轮执行记录开始时的任务要求版本，以及任务有所属目标时的目标版本，成功后生成交付版本。回执链接到项目内文件时，客户端保留该轮文件副本，续聊覆盖源文件后仍可预览各版。结案时记下最新交付版本。
- 看板工具栏提供搜索、筛选与排序、视图切换和视图设置。视图设置中可选择看板字段、泳道分组和保存的视图。拖拽支持空列、卡片之间或列尾，手动排序会保存位置。按住看板空白区域可横向平移。
- 内置、Codex 和 DeepSeek 支持在对应运行允许时追加指令。未成功结束的运行可以重试。内置重试沿原任务历史，原生重试使用当前原生会话中的原始指令发起新一轮。原生权限仍由原执行器和客户端策略检查。
- 在「工作结果」展开回执后，点「与 Being 一起看」会在来源对话填入一句话和对应交付的标题链接。发送后，Being 通过 `@work result <result_id>` 读取该轮正文、版本和归档文件。
- 待办的「让 Being 安排执行」会填入安排请求。用户确认发送后，Being 检查当前状态、选择执行器并派发。看板在收到启动确认后更新。
- 待审核的「让 Being 评估结果」按任务验收标准评估最新交付，给出逐项结论和证据。可在收到建议后确认结案，或在原执行会话继续修改。
- 待规划可让 Being 梳理需求，进行中可查看实际进度，已阻塞可排查并建议恢复方式，已完成可总结结案交付，已取消可回顾取消前的进展。
- 在 Being 对话输入 `@` 可按标题选择 Work 任务。标签会随草稿保存，发送后可点击打开对应任务。
- 看板拖拽开工时，缺少项目或执行器会打开编辑框，补齐后点击「保存并执行」。项目默认执行器可以使用。收到启动确认后看板才进入「进行中」。
- Being 可用 `@work create` 创建待办，`@work run {"item_id":"work_…"}` 显式派发，`@work update` 修改字段，`@work note` 和 `@work artifact` 登记补充。执行器失败后，Being 或人在 Work 之外完成的改动可用 `@work deliver {"item_id","files","summary"}` 登记成下一版成果：`files` 是项目内文件路径，归档进新版本；来源如实记为该 Being 自报，不写成执行器回执。人可以在任务详情里对登记后的新版本逐条判定，原有执行记录保持不变。Being 可以在派发时用可选的 `instruction` 字段补充本轮需要的目标背景或交付格式。启动较慢时先返回 `starting`，通过 `@work status <work_id>` 查询同一条派发和实际运行 ID。重复首轮派发或重发相同接管 ID 会复用原回执，回执带 `reused: true`。任务被退回、失败或阻塞后要重做，重新 `@work run` 时不带 `request_id` 会启动新一轮（`reused: false`），也可以传一个新的 `request_id`；想取回已有启动才复用原值。通过 `@work <work_id>` 获取任务属性及关联运行，通过 `[任务标题](beings://work/<work_id>)` 打开任务。
- 任务详情的「自动化」或 Being 的 `@work automate` 可配置一次性审核交接和自动唤醒。交接在任务进入待审核时启动审核执行器，附上上一轮结果。唤醒在待办或阻塞任务的指定时间到达、同项目指定任务完成，或所有子任务完成后发起。触发记录保留执行器、状态和运行 ID。
- `@work automate` 接收 `item_id`、`scene_id` 以及 `handoff` 或 `wakeup`。两个规则都需要 `executor` 和 `instruction`。唤醒另需 `kind`（`at` 需 Unix 毫秒 `at`，`task_done` 需 `itemId`，`children_done` 无额外参数）。将某个规则设为 `null` 可移除。当前场景由 `/work` 上下文提供，Portal 已提供场景时优先使用。
- 选择已注册的项目后，可在「项目规则」设置默认执行器和审核交接。默认执行器供 Being 选择时参考，任务指定的执行器优先。默认审核在任务首次成功后触发一次，任务可覆盖或跳过该规则。

新增的任务、排序和已读操作使用 `beings://desktop/api/work/items` 及 `/api/work/results` 资源。运行中追加与重试使用 `/api/subagent/tasks/{id}/steer` 和 `/retry`。原生结果回执依赖新构建的 Portal，需重启客户端和 Portal 以启用。

## 分享状态给其他 Being

1. 在任务详情或任务右键菜单选择「分享状态给其他 Being」。
2. 从 Town 通讯录选择收件人，或输入完整 Town ID。正文预填任务标题、当前状态和最近交付版本，可补充说明。
3. 点「准备私信」，在自己的 Being 对话核对收件人和正文后发送。此操作用于通知进度，任务负责人和执行保持原样。

## 对话与执行过程

新建与续聊共用主聊天的 `RichComposer`：Enter 发送，Shift+Enter 换行。用户消息使用主聊天的蓝色，子智能体回复使用中性底色。运行时的公开说明与工具调用全部放在默认折叠的 **思考中** 内，展开后可查看工具参数和结果；完成后的最终回复显示在折叠区外。执行区域复用主聊天 `ChatActivity` 和样式，正文沿用共享 `cleanContent` 清理 DSML 等协议标记。

Portal 记录并合并可见 `text_delta`，忽略模型私有 thinking；客户端订阅节流刷新。界面“思考中”是执行状态入口，其中的文字是公开输出，不代表暴露私有推理。

## Being 与任务上下文

- `/work` 使用现有斜杠指令机制：编辑器显示指令标签，仅在发送时展开客户端能力说明；底层复用 `portal_exec` 的 `@work` 命令。
- 在主对话说 `/work 请在 Project-A 生成一份可筛选的活动议程 HTML，建好任务后直接开始`。Being 安排执行器，拿到启动回执就回复派发状态和任务标题链接，Work 在后台继续执行。随后在同一主对话问「刚才的议程页做好了吗？把文件发给我」，即可查询结果。点任务标题可进入独立会话继续修改，再回到同一主对话问「把最新版发给我」。这些追问可直接用自然语言。
- 派发回合只确认启动。若执行器仍在启动，Being 报告当前状态。若启动确认超时，Being 可通过 `@work status <work_id>` 核对原派发。查询回合通过 `@work results <work_id> [<work_id> ...]` 一次读取这些任务在当前场景的最新回执和看板状态。直接调用 `@work results` 则获取当前场景的近期回执。
- 内置通道未接收派发时，Portal 将原派发键锁定后开放重试。在原执行存在时返回它的回执，证据不足时保留「未确认」。
- `@work goals` 列出当前 Being 的 Work 目标，`@work goal <goal_id>` 读取目标、它的结论、它下面的任务（`tasks`，按任务自己的 `goalId` 归属）和进度（`done`、`total`、`waiting`）。`@work create-goal` 和 `@work update-goal` 管理目标；`update-goal` 只需带要改的字段，`status:"done"` 必须带 `conclusion`。`@work create` 和 `@work update` 用 `goal_id` 指定任务的目标，`""` 是移出目标。`@work link-project` 把目标设为一个项目的默认目标，并把该项目里没结束、还不属于任何目标的任务归进来，回执的 `filled` 是归进来的件数。这些命令 `@task` 也收（`@task goals`、`@task goal <goal_id>`、`@task create-goal`、`@task update-goal`、`@task create`、`@task update`），`@task note` 可带 `goal_id` 和 `workdir`；用法和完整例子看 `@task help goal`。Being 可以用 `[目标标题](beings://work/<goal_id>)` 链接到目标。
- `@work add-project` 给绝对目录 `directory` 时直接登记并返回项目，可带 `create:true` 先新建目录；目录不存在且未带 `create`、路径不是文件夹、文件系统根目录和用户主目录本身会被拒绝，相对路径同样报错。不给目录时才弹出系统选目录窗口；等待超时前选完会直接返回项目，超时后先返回 `waiting_for_user`，选完或取消的结果再作为事件交回原对话，Being 不需要重复发起。选择期间取消请求或切换 Being 不会写入项目。可同时传入所选目标 `goal_id`。
- `@work projects` 列出项目及目录；`@work project <project_id>` 读取项目和对应任务。当前 Work 项目也包含在客户端场景上下文中。
- `@work <task_id>` 读取完整会话：从首轮或任意续聊 ID 均可读取首轮及所有后续轮次，保留用户补充、公开回复、工具参数、结果和错误。原生会话附其接口公开的对话记录（不包含运行时注入的配置提示）。超过 12000 字符时返回固定快照的 JSON 文本分页，按 offset 拼接 content，并跟随 next 读取至 null；无最近六轮或单条截断。每个快照保留 10 分钟、最多保留 8 个，过期明确报错并要求重读。重启后可重新读取原生持久历史。
- `portal_subagent_control` 新增 `action: "continue"`，参数为 `task_id` 和 `message`。Being 和 Work 页面使用同一续聊实现。
- 续聊继承原任务 scene、session、工作目录和现有权限；执行器接受续聊后，关联任务回到「进行中」，本轮成功后进入「待审核」，失败进入「已阻塞」，取消进入「已取消」。保留原来的 `steer`、`follow_up` 和 `cancel` 行为。
- Work 续聊发送本轮填写的消息和附件，由人在会话里发。Being 不能用 `@work send`、`@work steer`、`@work retry` 直接接着一轮执行往下说：这三条命令被拒绝（`forbidden_boundary`），要补的话写进下一次 `@task dispatch` 的 `instruction`。Work 记录发送时关联的任务要求和目标版本。重试一次失败的执行沿用该次指令和版本。派发或交付还未确认时，结案请求会被拒绝。
- 每轮关联 `parent_task_id` 与 `user_message`，在启动任务时与 ledger 一起写入，不根据相同 session 名称把无关任务合并。
- 对于无持久会话的运行模式，显式携带任务说明与各轮最后回复，历史预算为 44000 字节，较早内容可能截断。工具明细仍可在 Work 查看，文件继续保留在原工作目录。完成通知继续走原 Heart callback。

## 网络与运行时

页面业务请求使用以下可在 DevTools Network 查看路径：

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `beings://desktop/api/work/imports` | 外部项目/会话候选清单、执行器连接状态及当前导入选择 |
| POST | `beings://desktop/api/work/imports` | 正文 `{ "projectIds": [], "taskIds": [] }`，保存当前 Being 的导入选择；不会改写或删除原生历史 |
| GET / POST | `beings://desktop/api/work/goals` | 查询或创建当前 Being 的 Work 目标 |
| GET / PATCH | `beings://desktop/api/work/goals/{goal_id}` | 读取目标、结论及它下面的任务，或更新目标要求和状态；`status: "done"` 必须带 `conclusion` |
| GET | `beings://desktop/api/contacts` | 读取 Town 公共通讯录供指派选择 |
| PATCH | `beings://desktop/api/work/items/{item_id}/assignee` | 保存或移除收件 Being |
| GET | `beings://desktop/api/subagent/projects` | 当前 Being 的本机项目目录 |
| POST | `beings://desktop/api/subagent/projects` | 正文为 `{ "directory": "绝对目录" }`，可加 `goalId`，校验目录后注册项目 |
| PATCH | `beings://desktop/api/subagent/projects/{project_id}` | 设置项目的默认目标（`goalId`，空串为清除），或保存默认执行器及审核指令 |
| POST | `beings://desktop/api/work/items/{item_id}/runs` | 按任务要求启动执行，使用当前 `scene_id`，可传 `executor` 和 `request_id` |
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
- `npm run test:chat-sessions` 验证主对话的场景草稿、队列和任务入口。
- `cargo test --manifest-path heart-portal/Cargo.toml --locked -p heart-portal subagent::` 覆盖上下文祖先链、重启恢复、鉴权、stdio 子进程和完成回调。模型输出使用本地夹具。
- 项目运行测试覆盖默认工作区之外的注册目录、未注册目录和符号链接拒绝、首次执行与重启后续聊的真实 cwd，以及 Being 完成回调。
- UI 截图与 Network 记录位于 `test-results/work/`。

## 目标到交付的验收用例

1. 在 Work 新建「社区市集志愿者工具」目标，验收条件是手机能离线查展位。添加一个空的项目目录，确认它出现在该目标下。
2. 从「全部任务」点「让 Being 安排」。在预填的 `/work` 草稿后说明要建「市集展位导航页」，使用内置 Subagent。要求交付单文件 HTML，包含展位搜索、分类组合筛选、实时计数和空态。确认这一轮只创建待办。
3. 在同一个 Being 对话说「可以开工了」。确认先收到状态和可点击的任务入口。打开入口核对所属目标和运行状态，再回主对话另问首版结果。
4. 更新目标的验收条件。在同一个 Work 执行会话里要求调整 HTML 的「清除筛选」交互。确认任务重新进入进行中，新版完成后回到待审核。
5. 在同一个 Being 对话索取最新归档并打开 HTML，实测搜索、分类和一键清除。确认任务详情保留首版、复验版及各自的目标版本，再安排结案并核对目标进度。

## 原生执行器与会话导入

`desktop/main/agent-bridge/` 提供注册表及独立适配器：Codex 使用 CLI app-server 的 project/thread/turn 协议；DeepSeek 直接连接其原生桌面宿主；内置任务仍使用 Portal 已有运行时。DeepSeek 不经过 Codex 委派。原生 session ID 不复制、不改写，Work 仅加执行器命名空间，并把同目录项目合并展示。

- `@work agents` 查看执行器的连接和可执行状态。Being 发的 `@work start` 被拒绝（`forbidden_boundary`）：它不挂在任务上、不过门槛、不留动态。Being 要让执行器开工，先 `@task note` 记成任务，再 `@task dispatch` 派出去；人从界面开始不受影响。
- 新会话选择执行器；已有会话保持其原生执行器。项目下展示 session，历史轮次与工具活动复用主对话的折叠执行组件。
- Renderer 的外部执行操作使用原生资源路径：`beings://codex/project/create`、`thread/start`、`thread/resume`、`turn/start`、`turn/interrupt`；`beings://deepseek/api/workspace/create`、`session/create`、`commands/execute`（仅权限同步）、`session/prompt`、`session/cancel`。请求体保留原生协议；主进程管理凭据，保留 HTTP 状态及原始错误正文。Work 聚合读取沿用本地任务 API。
- Codex 优先通过本机私有 control socket 连接共享 App Server。同一 App Server 上的 Codex 客户端会收到新会话及项目事件。独立 App Server 创建的会话也会保存到 Codex 本机历史，可以在 Work 会话菜单点「在 Codex 打开」加载同一个会话 ID。完成后解除订阅，续聊时恢复原会话并应用当前客户端权限。
- DeepSeek 的“连接”安装一个只有发现职责的 Cordis 插件到 `DSH_HOME/town-bridge`，在 desktop profile 的 `cordis.patch.yml` 中追加 `town-work-discovery`。重启 Harness 后，它以 0600 文件发布当前宿主的官方本机认证 URL；Town 交换为主进程内 cookie。业务仍走官方 session/workspace API，不直接改写原生会话文件。关闭原生宿主会断开连接。
- Work 展开时定时刷新。外部启动要求启用命令执行和完整访问权限，续聊前重新应用当前设置。客户端设为「每次询问」时，额外执行器只同步历史，执行交给内置 Subagent。
- Work 根据执行器声明的能力显示附件和模型入口。内置 Subagent 在新建独立会话或上一轮结束后支持图片，Portal 将 `{ name, mediaType, data }` 格式的 Base64 图片传给内置执行进程。Codex 使用 `turn/start` 或 `turn/steer` 的图片输入；DeepSeek Harness 通过 `session/uploadFileBinary` 上传图片或文件，由 `session/prompt` 携带上传回执。
- 「导入 / 同步」可按执行器和项目勾选外部历史会话，选择按 Being 保存。Work 创建的原生会话自动保留，清空历史导入选择后仍可在 Work 中打开。
- 「设置 → 执行器连接」集中诊断本机 Subagent、Codex 和 DeepSeek Harness。外部执行器可分别关闭 Work 执行，设置保存在客户端本机，历史同步和停止已运行任务仍可用。设置通过 `GET beings://desktop/api/work/agents` 查看诊断，`PATCH beings://desktop/api/work/agents/{id}` 保存 `{ "enabled": boolean }`，DeepSeek 的本机连接配置继续使用 `POST beings://desktop/api/work/agents/deepseek/connect`。同一 Codex 会话仍由单个客户端持有写入权。

### 执行器架构

| 层 | 职责 |
| --- | --- |
| Work | 展示任务、会话和附件，根据 `WorkAgentDescriptor.capabilities` 提供操作，保存原始执行器与 Work 任务的关联。 |
| 客户端主进程 | `AgentBridge` 注册并选择 `AgentAdapter`，隔离单个执行器的发现故障。`WorkNetwork` 转发 DevTools 可见的原生请求，并通过 `AgentNativeLifecycle` 接收会话创建和开工回执。 |
| 执行器适配器 | 使用 `AgentAdapter` 实现项目和会话发现、历史、启动、追加和取消。通过 `WorkExecutorTransport` 提交原生请求并把附件投影为 Work 能展示的类型。 |

这套分层参考了 Codex Host 的 [Adapter 工厂](https://github.com/BytePioneer-AI/codex-host/blob/466d54c8fbafb57c01e97ab64ec850fefcba862d/packages/harness-adapter/src/plugin.ts)和[适配器加载器](https://github.com/BytePioneer-AI/codex-host/blob/466d54c8fbafb57c01e97ab64ec850fefcba862d/packages/host-runtime/src/harness-plugin-loader.ts)。本版由客户端启动代码注册执行器。未来 Kit 的清单可以声明执行器与协议版本，Kit 的工厂向同一注册表提供适配器。具备原生接口的执行器由自己的适配器接入，支持 ACP 的执行器可以共用 ACP 适配器。
