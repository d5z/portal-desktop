# Portal、事项与成果的存储规则

**查进度和验收读事项主账本，项目修改保存在工作目录，新报告可保存在本轮交付目录，核对交付版本读归档快照。** 这些记录通过任务 ID、执行 ID 和成果 ID 关联。单独复制工作目录无法恢复事项列表。

## 先定位目录

| 符号 | 含义与定位方式 |
| --- | --- |
| `D` | [客户端数据目录](../desktop/main/app/profile.ts)。显式 `PORTAL_DESKTOP_USER_DATA` 优先。新安装默认使用 Electron 的 `appData/portal-desktop`，macOS 为 `~/Library/Application Support/portal-desktop`。升级时也检查旧目录 `appData/Beings`。 |
| `B` | `SHA-256(endpoint)` 的小写十六进制值。按保存的 Being 地址原文计算。相同地址共用事项历史。 |
| `H` | Home 配置的标识，取 `SHA-256(JSON.stringify([homeAccountId, endpoint]))`。同一地址下不同 Home 账号各有自己的 Portal 配置和默认工作目录。 |
| `W` | 当前 Being 的 Portal 实际工作目录。新任务和独立会话默认使用其 `Work` 子目录。 |
| `S` | 内置执行器的状态目录。按 TOML 的 `[subagent].state_dir` 或 Portal 的默认身份目录计算，并和[运行状态](../desktop/main/portal/status.ts)核对。默认位于 `~/.heart-portal/subagent/<16 位标识>`。 |

未显式指定目录时，客户端沿用带有 `.desktop-profile` 标记的目录。首次从 0.1.21 升级时沿用原连接文件的选择规则。两个目录都没有连接文件时，先查安装恢复记录 `client-install.json`，再查当前环境的 Home 会话、登录标记或本地会话文件。这些会话文件只用于判断目录是否用过，主对话和自建会话权重相同。同一优先级下沿用 `portal-desktop`。正式环境使用 `home-session.json`，开发环境使用 `home-session-dev.json`。

配置、Home 和会话目录读取成功后，客户端才在所选目录写入标记。退出登录时保留标记。显式指定的数据目录不参与默认目录选择，也不写入标记。跨目录恢复须手动处理。

路径中的散列用于寻址。账本可能包含任务正文、摘要、文件位置和对话引用。散列不能加密数据。具有同一个系统用户权限的进程仍能读取本地文件。

## 文件由谁管理

以下路径相对于 `D`，按需生成。用户文件和内置执行日志单独列在下一节。

| 路径 | 写入方与用途 | 生命周期 |
| --- | --- | --- |
| `connection.json` | [SettingsStore](../desktop/main/app/settings.ts) 保存已提交的连接、Portal 路径、默认工作目录和加密凭据 | 保存成功后替换，忘记连接时删除 |
| `home-portal-<H>.toml`、`desktop-portal.toml` | 前者由 Home 绑定生成，后者用于直接连接。Portal 从中读取工作目录、工具及模型配置 | 已有绑定复用配置。损坏的 Home 配置先保留为带 UUID 的备份。外部导入的 TOML 仍由原文件管理 |
| `workspace-change.json` | [Portal 目录模块](../desktop/main/portal/workspace.ts)记录切换前后的路径、Being 摘要、Home 归属和复制选择 | 成功后清理。失败保留供相同目录重试，启动时以已提交的连接为准 |
| `portal-service.json`、`.portal-*.json` | 后台服务登记、就绪信息、本机调用凭据及运行状态 | 只供当前设备运行使用。不要公开、同步或用作业务备份 |
| `work-projects/items/<B>.json` | [WorkItems](../desktop/main/work/items.ts) 写入目标、任务、依赖、执行、成果索引、回执和验收 | **事项主账本**。切换默认工作区仍保留 |
| `work-projects/<B>.json` | [WorkProjects](../desktop/main/work/projects.ts) 登记项目、绑定目录和项目规则 | 结合主账本里的移除标记、显示名称和导入信息生成列表 |
| `work-projects/imports/<B>.json` | [WorkImports](../desktop/main/work/imports.ts) 保存纳入显示的项目和会话 ID | 不复制外部项目内容，导入本身也不授予文件访问权限 |
| `work-projects/workspaces.json` | [Workspaces](../desktop/main/work/workspaces.ts) 按 Being 记录历史根目录 `roots` | 只用于校验已有执行目录。忽略旧版的 `selected` 和 `selectedByOwner` |
| `work-projects/outputs/<B>/<任务 ID>/<UUID>/` | [主进程](../desktop/main/work/runs/output.ts)按轮分配，保存可编辑的交付原件 | 首次派发、续聊及返工各自分配。按原指令重试失败的执行时沿用原目录。归档重试也使用原目录 |
| `work-projects/deliveries/<内容 SHA-256>/<文件名>` | [归档器](../desktop/main/work/deliveries.ts) 保存交付时的字节 | 多个版本可能共用同一个快照。不能按单条任务删除目录 |
| `work-projects/execution/<B>/` | 旧版分配过的执行目录 | 旧记录仍可引用，保留到确认无依赖 |
| `work-agent-connections.json` | [智能体注册表](../desktop/main/agent-bridge/registry.ts) 保存默认智能体、停用列表、权限和托管更新偏好 | 当前客户端共用。停用默认智能体会清除默认选择。旧版的 `cliFirst` 和 `terminalOptions` 不再生效 |
| `work-executors/<智能体>/` | [CLI 管理器](../desktop/main/agent-bridge/managed-cli.ts) 保存托管版本和 `current.json` 中的来源、版本目录与自选程序路径 | 校验并切换后生效。系统安装由用户管理 |
| `work-claude-sessions/`、`work-agv-sessions/`、`work-gemini-sessions/` | [执行器适配层](../desktop/main/app/bootstrap.ts) 保存 Work 发起的轮次、工具结果和附件引用 | 原生工具可能另存历史。早期通过 Antigravity 入口运行的 Gemini 会话仍使用原记录 |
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
    │                          ├─ deliveryDirectory → 本轮交付原件目录
    │                          ├─ deliveryError → 执行完成后归档失败的原因
    │                          ├─ archivedWorkdir → 首次迁移前的位置，用于解析归档中的绝对链接
    │                          └─ files[序号]
    │                              ├─ source → 可编辑的原件
    │                              └─ path → 快照，配套 bytes 和 sha256
    └─ acceptedResultId、acceptedDeliveryVersion、acceptedPlanVersion → 验收依据
```

1. **登记**。任务和创建回执 `creations` 一起提交。相同请求重试复用回执。登记无需提前创建执行目录。
2. **派发**。[派发器](../desktop/main/work/runs/dispatch.ts) 在实际启动时确定目录。启动回执保存该轮选择，任务的 `executionDirectory` 保留最近确认的目录及来源。排队中的首次执行仍按启动时的设置分配。创建页、编辑器和派发器共用[目录选择规则](../desktop/shared/work/domain.ts)。独立任务已有执行目录时，再归入带文件夹的项目只改变归类，重跑继续使用原目录。独立会话及续发用 `runRequests` 核对请求，`runRoots` 关联续发轮次与原执行。
3. **执行**。内置 Portal 在 `S/ledger.json` 记录任务状态，在 `S/task-<taskId>.jsonl` 保存活动。外部执行器由各自适配器读取历史。`pending` 记录待收集的执行，`blockers` 保存待处理问题。执行器返回 `done` 只说明本轮结束。轮末提问保存在 `results[].inputQuestions`。待答复期间，`blockers[].inputRequest` 将这组题目和选项绑定到本次请求 ID。提交成功后清除请求并保留答复记录。未提交的选项只在界面内存中保留。
4. **交付**。[结果收集](../desktop/main/work/runs/collection.ts) 先从回复确定交付清单。相对路径按本轮工作目录解析，绝对路径可指向工作目录或本轮交付目录。核对真实路径后保存快照。明确声明的文件无法归档时，保留原回复和 `deliveryError`，不从正文找替代文件。单次交付最多 20 项，单文件上限 32 MiB。超限时列出漏收文件，整轮暂不进入验收。未列出的工作文件仍可能只在执行目录中。结果数量、文件引用数量和独立快照数量通常不同。
5. **预览与验收**。当前文件优先打开原件。缺失时可选快照。消息、成果、历史和回退预览使用[成果接口](../desktop/main/work/routes/results.ts)按结果 ID 和原清单下标读取快照。归档 Markdown 的链接和行内代码中的文件路径只在同版清单中查找，支持相对路径、绝对路径及已记录的迁移前路径。未归档的本地路径只显示为文本。同名且字节相同的报告可以共用快照，列表按来源区分，点击时仍使用各自在清单中的位置。预览不会派发、验收或标记已读。待验收时补件会沿用执行 ID，另存结果 ID、清单和版本号，原分项判定保留在旧版。验收后新增的任务资料不改变已验收清单。自动审核和下游读取对应版本的归档快照。

归档失败的执行记录保留 `status: done`，任务进入 `delivery_failed`。此时没有新交付版本，也不会自动审核或唤醒下游。用户点「重试归档」时，主进程按原结果、原计划和原路径重新读取文件。成功后给同一执行分配交付版本，进入 `review`。并发重试、旧轮或已取消的请求在提交时会再次核对。旧账本中仅由归档失败产生的阻塞在加载时恢复为归档失败，保留真实提问和原回调回执。

手动添加文件时，桌面端先调用 `artifact-source` 核对工作目录、项目目录、文件真实路径和待验收结果 ID。核对不写入交付物。确认时 `artifacts` 再次解析，来源或交付已变更时要求重新核对。工作目录与项目目录不同时，非交互调用需提供原件的真实绝对路径。待验收时也可用本轮交付目录内文件的绝对路径补件。归入项目不会扩大文件收录范围。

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
