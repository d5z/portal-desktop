# Portal、事项与成果的存储规则

**查进度和验收读事项主账本，改文件去执行目录，核对交付版本读归档快照。** 三者通过任务 ID、执行 ID 和成果 ID 关联。单独复制工作目录无法恢复事项列表。

## 先定位目录

| 符号 | 含义与定位方式 |
| --- | --- |
| `D` | [客户端数据目录](../desktop/main/app/profile.ts)。显式 `PORTAL_DESKTOP_USER_DATA` 优先。新安装默认使用 Electron 的 `appData/portal-desktop`，macOS 为 `~/Library/Application Support/portal-desktop`。升级时也检查旧目录 `appData/Beings`。 |
| `B` | [Work 存储键](../desktop/main/work/persist.ts)使用 `SHA-256(JSON.stringify([subject, endpoint]))` 的小写十六进制值，按权限主体和 Being 地址隔离。没有主体的客户端沿用 `SHA-256(endpoint)`。旧版仅按地址保存的文件保留在原处，不会自动归给新主体。 |
| `H` | Home 配置的标识，取 `SHA-256(JSON.stringify([homeAccountId, endpoint]))`。同一地址下不同 Home 账号各有自己的 Portal 配置和默认工作目录。 |
| `W` | 当前 Being 的 Portal 实际工作目录。新任务和独立会话默认使用其 `Work` 子目录。 |
| `S` | 内置执行器的状态目录。按 TOML 的 `[subagent].state_dir` 或 Portal 的默认身份目录计算，并和[运行状态](../desktop/main/portal/status.ts)核对。默认位于 `~/.heart-portal/subagent/<16 位标识>`。 |

未显式指定目录时，客户端沿用带有 `.desktop-profile` 标记的目录。首次从 0.1.21 升级时沿用原连接文件的选择规则。两个目录都没有连接文件时，先查安装恢复记录 `client-install.json`，再查当前环境的 Home 会话、登录标记或本地会话文件。这些会话文件只用于判断目录是否用过，主对话和自建会话权重相同。同一优先级下沿用 `portal-desktop`。正式环境使用 `home-session.json`，开发环境使用 `home-session-dev.json`。

配置、Home 和会话目录读取成功后，客户端才在所选目录写入标记。退出登录时保留标记。显式指定的数据目录不参与默认目录选择，也不写入标记。跨目录恢复须手动处理。

路径中的散列用于寻址。账本可能包含任务正文、摘要、文件位置和对话引用。散列不能加密数据。具有同一个系统用户权限的进程仍能读取本地文件。

## 旧版记录与直连凭据变更

连接就绪且桌面窗口可见后，如果发现仅按地址保存的旧版项目、任务或成果，客户端会提示确认归属。未标记身份的内置执行器历史需单独确认。取消后保留原件。认领记录存放在 `work-projects/history-claims`，按来源区分，避免不同账号重复导入。同一 ID 以当前记录为准，中断后仅已确认的账号能继续。历史执行器记录只作为任务摘要展示，不恢复进程控制权。

同一地址连续更换直连凭据时，客户端按最近使用顺序逐个询问历史归属。新导入的外部会话和项目选择只作归档。发现同名项目时可展示名称，重新选择前不将其目录用于执行。对于旧版已经导入的重合关联，用户可逐项保留或归档，取消本次核对不会写入选择。当前身份独立管理的会话、活动任务和待完成的轮次继续保留。核对完成后在该来源的认领记录写入 `linksReviewed`，避免重复提示。

重新选择历史项目后，派发审批会核对当前项目目录和目录身份。旧的空目录授权不覆盖新目录。内置执行器首次登记该目录时沿用原项目 ID、名称、目标和规则。若旧账本同时存在同一 ID 的空目录记录和已登记目录记录，读取时合并显示，后续保存时只写一条，不继承旧记录的目录授权。

同地址更换直连凭据时，若新进程就绪后提交失败，客户端先停下候选进程，再恢复原配置和连接。若恢复连接时再次写入失败，客户端记录该错误，在内存中恢复原身份，并继续恢复此前运行的后台服务。

导入保留项目、任务、交付和原始文件，将原执行路径仅作归档信息保留，项目须重新选择目录。移除旧目录授权、派发、自动接力、待发回调和自动续跑状态。重新执行需用户另行操作。自动审核或问题答复产生的新回调须由已认证的 Relay 返回原提交标识、步骤和场景。本机还会核对当前账号、任务和交付版本或问题。该关联只允许对应的 Work 操作，不能当作用户聊天或文件授权。普通结果只可查原任务，关联并行组须核对父事项、请求和子任务。复核流程同时核对执行与复核结果。

任务完成后保留最近一次运行记录。回调须与最新执行和交付版本一致，仍在执行、等待本轮结果或已有新交付时，旧回调不能验收。要求人工验收的事项仍需用户确认。Being 验收完成后可读回对应事项。独立复核自动通过后，原回调仍可只读查询已验收的事项、交付清单及这次执行和复核的结果。

Being 已收到验收通知但尚未开始验收时，补交文件会生成新版本并单独通知。验收开始后再补交，旧通知只可查看同一任务、同一计划下连续补交的版本，最新版本由用户验收，不再发送第二次通知。旧回调不能验收新版本。

删除前按当前身份、审批版本、实际记录和受影响清单复核，忽略界面临时生成的阻塞提示、通知状态和预览链接。交付文件与文件摘要发生变化仍须重新确认。

导入列表每次查询当前状态。修改选择、开关执行器后再改回原值，仍需实际执行并检查授权。删除和带请求标识的执行操作保留去重。启动、排队和送达未确认等中间回执不作为最终结果缓存，重试时查询原派发记录。

首次发送前，账本用事件 ID 记录通知标题、摘要和关联范围。重试沿用原文，重新核对身份、任务、版本和目标。即使切换界面语言或修改标题，也不会改变已发送的通知。明确冲突停止重试，未获回执的通知继续按原计划重试。

直连同一地址更换凭据时，可使用该身份独立目录，或明确确认沿用原目录。原目录不会移动，旧身份保留原有权限。沿用目录不会复制授权或完全访问状态。Home 同账号刷新仍沿用原机制。选择独立目录时，实际新目录随连接和托管 TOML 一起提交，失败时回滚。外部 TOML 管理的目录需确认沿用，或取消后先修改外部配置。换凭据本身不会改写该文件。同目录更换凭据也会暂停 Work，待新连接启动成功后再提交。

相同直连地址换凭据后，客户端只在加密连接记录里记住前一个身份的分区标识。项目、任务、成果和导入选择需另行确认后才会导入，执行器历史只导入摘要并单独确认。同一对身份按来源去重，保留原账本。共享目录不代表同意导入，取消导入不影响目录选择。

导入旧版或上一身份的记录时保留项目展示选择。外部会话的旧勾选记录和运行编号仅供归档，不加入当前身份的会话列表，也不能据此读取、续发或停止会话。原有交付和执行记录仍保留。当前身份已选择的会话不受影响。用户重新选择外部会话时，应用会重新核对可用会话，旧回执不提供当前会话的来源对话、状态或执行策略。

聊天窗口可在确认归属后将旧版直连发件箱恢复为草稿。原对话、文字和附件随记录转入当前账号，未确认送达的记录会单独标注。恢复按原队列顺序保留原文和未保存的编辑稿，包括尚未输入内容的空白编辑。保存编辑或退回原文后仍需明确发送。恢复不会重发，也不会继承旧权限计划。用户手动发送后沿用正常聊天重试策略。纯图片请求使用本地“图片”摘要，不改变上游消息正文。

## 文件由谁管理

以下路径相对于 `D`，按需生成。用户文件和内置执行日志单独列在下一节。

| 路径 | 写入方与用途 | 生命周期 |
| --- | --- | --- |
| `connection.json` | [SettingsStore](../desktop/main/app/settings.ts) 保存已提交的连接、Portal 路径、默认工作目录和加密凭据 | 保存成功后替换，忘记连接时删除 |
| `home-portal-<H>.toml`、`desktop-portal.toml` | 前者由 Home 绑定生成，后者用于直接连接。Portal 从中读取工作目录、工具及模型配置 | 已有绑定复用配置。损坏的 Home 配置先保留为带 UUID 的备份。外部导入的 TOML 仍由原文件管理 |
| `workspace-pending.json` | 选择工作区后，在启动候选引擎前写入待提交的连接和权限事务标识 | 权限提交后才替换 `connection.json`。中断后按 SQLite 的提交记录恢复 |
| `workspace-change.json` | [Portal 目录模块](../desktop/main/portal/workspace.ts)记录切换前后的路径、Being 摘要、Home 归属和复制选择 | 复制后先核对任务目录，权限提交后才迁移 Work 账本并清理。若账本写入失败，启动或再次切换前会按已提交的连接重试，恢复成功后才可记录下一次切换 |
| `portal-service.json`、`.portal-*.json` | 后台服务登记、就绪信息、本机调用凭据及运行状态 | 只供当前设备运行使用。不要公开、同步或用作业务备份 |
| `work-projects/items/<B>.json` | [WorkItems](../desktop/main/work/items.ts) 写入目标、任务、依赖、执行、成果索引、回执和验收 | **事项主账本**。切换默认工作区仍保留 |
| `work-projects/<B>.json` | [WorkProjects](../desktop/main/work/projects.ts) 登记项目、绑定目录和项目规则 | 结合主账本里的移除标记、显示名称和导入信息生成列表 |
| `work-projects/imports/<B>.json` | [WorkImports](../desktop/main/work/imports.ts) 保存纳入显示的项目和会话 ID | 不复制外部项目内容，导入本身也不授予文件访问权限 |
| `work-projects/workspaces.json` | [Workspaces](../desktop/main/work/workspaces.ts) 按 Being 记录历史根目录 `roots` | 只用于校验已有执行目录。忽略旧版的 `selected` 和 `selectedByOwner` |
| `work-projects/deliveries/<内容 SHA-256>/<文件名>` | [归档器](../desktop/main/work/deliveries.ts) 保存交付时的字节 | 多个版本可能共用同一个快照。不能按单条任务删除目录 |
| `work-projects/execution/<B>/` | 旧版分配过的执行目录 | 旧记录仍可引用，保留到确认无依赖 |
| `work-agent-connections.json`、`work-executors/`、`work-agv-sessions/` | [执行器适配层](../desktop/main/app/bootstrap.ts) 管理连接偏好、工具和本地会话记录 | 原生执行器还可能有各自的历史存储 |
| `chat-sessions.json`、`chat-scene.json` | [对话模块](../desktop/main/chat/scene.ts) 保存会话索引和选中位置 | 完整对话和事项状态各有自己的来源 |

## 一条事项从创建到验收

```text
goals[].id ← projects[].goalId 或 items[].goalIds[]
projects[].id ← items[].projectId
items[].id ← parentId / dependsOn[] / results[].workItemId
    ├─ planHistory[]、stageHistory[]、questions[]、notes[]
    ├─ launches[].taskId → runIds[] → 内置或原生执行记录
    ├─ executions[].resultId → results[].id
    │                          ├─ workdir → 本轮工作文件的当前位置
    │                          ├─ archivedWorkdir → 首次迁移前的位置，用于解析归档中的绝对链接
    │                          └─ files[序号]
    │                              ├─ source → 可编辑的原件
    │                              └─ path → 快照，配套 bytes 和 sha256
    └─ acceptedResultId、acceptedDeliveryVersion、acceptedPlanVersion → 验收依据
```

1. **登记**。任务和创建回执 `creations` 一起提交。相同请求重试复用回执。登记无需提前创建执行目录。
2. **派发**。[派发器](../desktop/main/work/runs/dispatch.ts) 在实际启动时确定目录。启动回执保存该轮选择，任务的 `executionDirectory` 保留最近确认的目录及来源。排队中的首次执行仍按启动时的设置分配。创建页、编辑器和派发器共用[目录选择规则](../desktop/shared/work/domain.ts)。独立任务已有执行目录时，再归入带文件夹的项目只改变归类，重跑继续使用原目录。独立会话及续发用 `runRequests` 核对请求，`runRoots` 关联续发轮次与原执行。
3. **执行**。内置 Portal 在 `S/ledger.json` 记录任务状态，在 `S/task-<taskId>.jsonl` 保存活动。外部执行器由各自适配器读取历史。`pending` 记录待收集的执行，`blockers` 保存待处理问题。执行器返回 `done` 只说明本轮结束。
4. **交付**。[结果收集](../desktop/main/work/runs/collection.ts) 按本轮目录解析声明文件、链接和单独成行的路径。先确定交付清单，明确声明的文件无法归档时保留阻塞原因，不再从正文找替代文件。单次交付最多 20 项，单文件上限 32 MiB，真实路径须在该轮目录内。超限时列出漏收文件，整轮暂不进入验收。未列出的工作文件仍可能只在执行目录中。结果数量、文件引用数量和独立快照数量通常不同。
5. **预览与验收**。当前文件优先打开原件。缺失时可选快照。消息、成果、历史和回退预览使用[成果接口](../desktop/main/work/routes/results.ts)按结果 ID 和原清单下标读取快照。归档 Markdown 的链接和行内代码中的文件路径只在同版清单中查找，支持相对路径、绝对路径及已记录的迁移前路径。未归档的本地路径只显示为文本。同名且字节相同的报告可以共用快照，列表按来源区分，点击时仍使用各自在清单中的位置。预览不会派发、验收或标记已读。待验收时补件会沿用执行 ID，另存结果 ID、清单和版本号，原分项判定保留在旧版。验收后新增的任务资料不改变已验收清单。自动审核和下游读取对应版本的归档快照。

## 哪些文件跟随切换

| 操作 | 以后派发 | 已有文件和执行 |
| --- | --- | --- |
| 无项目、项目未绑定文件夹，或选择「任务工作目录」 | `W/Work/<B>/work_<UUID>/`。仅用于归类的项目可通过 `task.create` 指定 `useWorkDirectory: true` | 任务各有其目录。独立会话用 `session_<UUID>`，按无目录项目共享的对话可用 `proj_<UUID>` |
| 使用项目文件夹或隔离 Git 工作树 | 项目目录或 `<项目>/.being-worktrees/<任务 ID>` | 保留项目和 Git 的原有关系。隔离工作树与 `useWorkDirectory` 互斥 |
| Portal 选择「仅更改目录」 | 使用新的 Portal 默认目录 | 不复制。已有任务继续使用原位置 |
| Portal 选择「迁移内容」并保存 | 暂停新派发，有活动任务时提示稍后再试。停止旧进程，复制到空目录，核对目录树、文件内容和符号链接，新 Portal 就绪后提交 | [账本迁移](../desktop/main/work/migration.ts)只重定位当前 Being 在旧根下已复制的独立任务目录、文件引用及版本清单。旧版绑定了自定义 Work 根目录的任务保留原绑定。保留原件和快照。旧执行器原会话、其他 Being、绑定项目和工作树仍依赖原路径 |

在同一 Being 和同一会话内保存 Portal 设置时，聊天页保留未发送的草稿。

[迁移实现](../desktop/main/portal/workspace.ts)不跟随符号链接。复制或启动失败时保留旧配置和已复制文件。使用原源目录和目标重试时，已完整复制且逐项一致的目标可复用。内容有差异时保留两边，需另选空目录。客户端无法暂停其它应用的写入，迁移期间应停止外部编辑。

### 切换期间各模块的职责

1. [Work](../desktop/main/work/network.ts)暂停派发。已有写入、目录分配或任务执行时拒绝切换。已结束的轮次先在旧目录收集文件，暂缓可能启动排队任务的回调。
2. [Portal 控制器](../desktop/main/portal/controller.ts)协调进程启停和复制。[SettingsStore](../desktop/main/app/settings.ts)在验证期间向界面和 Work 提供已提交的目录。候选 Portal 就绪后，重新核对所选目录的真实路径，再提交连接配置。
3. Work 核对目标目录、登记历史根并更新账本。成功后清除切换记录，恢复派发并通知界面。若新进程未启动成功，恢复旧配置，保留副本供核对。
4. 若在写入连接配置后、更新账本前中断，下次启动会核对 Being、Home 归属和真实路径，再重试账本更新。若目标不可用、缺少应迁移的任务目录或账本写入失败，保留切换记录和原账本。恢复原目标后重启客户端即可重试。若中断时连接配置仍是旧值，启动时恢复客户端托管的 TOML 工作目录。

## 如何排查和备份

- 先核对当前连接和 `B`，再查 `items[].id`、`executions[].resultId` 和 `results[].files[]`。原件找不到时，用快照的大小和 SHA-256 核对归档。文件名相同不能证明是同一版本。
- 备份前暂停执行并退出客户端及后台 Portal。成套保留 `work-projects/`、当前和仍有引用的旧工作目录、项目及 Git 仓库。要恢复执行过程，还需备份内置状态目录和原生执行器历史。凭据及 TOML 单独加密保管。跨机器时需重新验证绝对路径、授权和系统钥匙串。
- 主进程在内存中缓存账本，用[串行写入和临时文件替换](../desktop/main/work/persist.ts)提交单个 JSON。运行期间不要手改。不同存储文件之间没有通用数据库事务。迁移依赖切换记录和可重复执行的路径更新。

## 与 Orca 的对应关系

Orca 的 [Profile 数据结构](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/main/persistence/profile-state/database/profile-state-database-schema.ts) 和[文档提交](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/main/persistence/profile-state/documents/profile-state-documents.ts)记录数据域版本及修订号，[任务存储](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/main/runtime/orchestration/db/tasks/task-store.ts)保存执行与依赖，[工作目录布局](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/shared/worktree/paths/orca-workspace-layout.ts)另行记录路径。Town 延续本机 JSON 账本和内容快照，保持配置、业务状态、执行记录和文件目录各自独立。若以后需要多进程并发写入，应先补齐存储版本、修订冲突检查和可回滚迁移，再决定是否引入 SQLite。
