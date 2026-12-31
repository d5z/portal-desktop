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
2. **派发**。[派发器](../desktop/main/work/runs/dispatch.ts) 先用预计的完整目录路径核算指令字节数，超限时不创建分支、工作树或本轮目录。启动回执保存该轮选择，任务的 `executionDirectory` 保留最近确认的目录及来源。排队中的首次执行仍按启动时的设置分配。创建页、编辑器和派发器共用[目录选择规则](../desktop/shared/work/domain.ts)。独立任务已有执行目录时，再归入带文件夹的项目只改变归类，重跑继续使用原目录。独立会话及续发用 `runRequests` 核对请求，`runRoots` 关联续发轮次与原执行。
3. **执行**。内置 Portal 在 `S/ledger.json` 记录任务状态，在 `S/task-<taskId>.jsonl` 保存活动。外部执行器由各自适配器读取历史。`pending` 记录待收集的执行，`blockers` 保存待处理问题。执行器返回 `done` 只说明本轮结束。轮末提问保存在 `results[].inputQuestions`。待答复期间，`blockers[].inputRequest` 将这组题目和选项绑定到本次请求 ID。新建的外部会话阻塞同时在 `blockers[].inputTurnId` 保存产生问题或失败的原始轮次 ID。旧记录从执行回执或对应结果取得来源。来源缺失或已变化时停止提交。提交成功后清除请求并保留答复记录。未提交的选项只在当前 Being 的界面内存中保留。
4. **交付**。[结果收集](../desktop/main/work/runs/collection.ts) 按[交付清单与快照](#交付清单与快照)处理本轮结果。预览与归档共用[文件链接解析](../desktop/shared/files/markdown.ts)。Windows 路径中的反斜杠保留为目录分隔符，例如 `[报告](<C:\交付\out\.hidden\(rev)\报告 100%.txt>)`。混用分隔符的 `C:/Task/out\_rev/report.txt` 仍指向 `out` 下的 `_rev` 子目录。含空格的路径须用尖括号包裹或对空格进行 URL 编码。相对路径按本轮工作目录解析，绝对路径可指向工作目录或本轮交付目录。核对真实路径后保存快照。明确声明的文件无法归档时，保留原回复和 `deliveryError`，不从正文找替代文件。单次交付最多 20 项，单文件上限 32 MiB。超限时列出漏收文件，整轮暂不进入验收。未列出的工作文件仍可能只在执行目录中。结果数量、文件引用数量和独立快照数量通常不同。
5. **预览与验收**。当前文件优先打开原件，缺失时可选快照。打开或刷新已验收交付的原件时，主进程计算本次预览字节的 SHA-256，界面与该版清单中的摘要核对，显示是否一致并提供「查看验收快照」。HTML 预览按预览 ID 固定小文件的字节或大文件的打开句柄。源码、摘要和页面响应共用本次预览的文件版本。刷新会生成新的预览 ID。相邻资源仍在受限目录内按需读取，不参与核对。仅有验收版本号的旧记录按该版本定位，缺少摘要时保留快照入口并提示无法核对。消息、成果、历史和回退预览使用[成果接口](../desktop/main/work/routes/results.ts)按结果 ID 和原清单下标读取快照。在项目原件的 Markdown 中打开子文件时，仅同版清单中的来源路径会关联验收快照。归档 Markdown 的链接和行内代码中的文件路径只在同版清单中查找，支持相对路径、绝对路径及已记录的迁移前路径。未归档的本地路径只显示为文本。成果清单以结果记录为准，缺少结果清单时读取执行记录或最近文件索引。只有没有版本号和清单的旧记录才从摘要恢复文件。正文按本轮来源完整路径匹配，参考链接不继承验收状态。同名且字节相同的报告可以共用快照，列表按来源区分，点击时仍使用各自在清单中的位置。预览不会派发、验收或标记已读。待验收时补件会沿用执行 ID，另存结果 ID、清单和版本号，原分项判定保留在旧版。验收后新增的任务资料不改变已验收清单。自动审核和下游读取对应版本的归档快照。

归档失败的执行记录保留 `status: done`，任务进入 `delivery_failed`。此时没有新交付版本，也不会自动审核或唤醒下游。用户点「重试归档」时，主进程按原结果、原计划和原路径重新读取文件。成功后给同一执行分配交付版本，进入 `review`。并发重试、旧轮或已取消的请求在提交时会再次核对。旧账本中仅由归档失败产生的阻塞在加载时恢复为归档失败，保留真实提问和原回调回执。

例如，回复 ``本轮交付：[议程](missing.html)。另一项任务的签到在 `brief.txt`。`` 时，只有 `missing.html` 属于本轮清单。议程后改用逗号、分号或换行接续签到说明，清单仍然只收议程。连续列出的多个文件及明确标为附件的文件一起归档。即使回复末行有 `WORK_DELIVERED`，也要等议程可读并成功归档后才能验收。补齐议程后点「重试归档」，验收后下游读取该版议程的快照。

「已完成。」等前一句不改变交付范围。回复 `已完成。本轮交付：[报告](<out/final report.md>)，[附件](data.csv)。参考：[旧稿](old draft.md)` 时，归档只核对报告和附件。参考字段里的坏链和正文中的代码示例不参与核对。如果把报告写成 `[报告](out/final report.md)`，未转义的空格会使 Markdown 链接无效。此时即使附件可读，整轮也会归档失败，不能验收或唤醒下游。可改用尖括号或 `%20` 重新交付。

### 交付清单与快照

超时轮次保留 `timeout` 状态。摘要区分最后成功的工具、未完成的操作和助手最后的进度说明。收集器只核对执行回执绑定的本轮交付目录，不从工作目录、原稿或进度链接推断成果。已归档的非空文档或媒体在结果和执行记录的 `files` 中保留，标为「部分成果（未完成）」。清单沿用 20 项和单文件 32 MiB 限制。目录为空时明确说明未找到可续用文件，无法核对目录或文件时单独提示。

内置任务超时或模型请求超限时，若暂时读不到活动日志，结果会保留 `pendingActivity` 标记。超时文件仍在首次收集时归档。后续收集（包括重启后）只补充进度、超限分类和仍待处理的阻塞提示，不重新扫描文件或恢复已忽略的提醒。日志读取成功后即清除标记，空日志也视为读取成功。

未完成稿从快照打开，不分配 `deliveryVersion`，不能作为正式版本验收或参与版本比较。任务摘要的 `latest_run.partial_files` 记录已收取的文件数。结果列表仅在确有文件时列出该超时轮，标记 `partial: true`。用户在原会话补充要求后，续发消息引用上轮快照，另建本轮交付目录。单纯预览不会启动续作。原输入重试沿用原执行目录和交付目录。

取件、补件、复核和下游派发先按结果 ID 读取 `results[].files`。旧账本缺少这份清单时，沿用同一结果的执行记录。下游的文件路径只来自验收稿的快照。即使旧结果没有快照，也不把摘要里的本地链接当作可用原件传给下游。原回复保留在账本中。

执行器只返回末轮文本时，[清单解析器](../desktop/main/work/delivery-manifest.ts)按 Markdown 的标题、字段、列表层级和表格区分交付与参考。以下两行都要归档，参考列不参与校验。

| 交付物 | 文件 | 参考（仅供对照） |
| --- | --- | --- |
| 主件 | `report.md` | `input.csv` |
| 附件 | `SHA256SUMS` | |

标题「本轮交付」后的表格、首列为「交付物」的字段行也适用。输入文件、参考文档及其子项不参与交付，同级「另附」和「附件」仍需归档。只有参考行的表格不会覆盖表外的主件。明确的文件栏缺值、坏链和缺件都会阻止验收。

纯文字总结无需声明文件。正文中的 `Node.js`、域名和代码表达式不构成交付声明。为兼容旧执行器，独立行的文件名仍可参与归档。含空格的名称推荐用 Markdown 尖括号链接明确边界。下游派发时只从验收版本取文件，说明中剔除本地引用和该版原件路径，保留普通正文与网页链接。

交付可以显式列出无扩展名的校验清单，例如 `[校验](SHA256SUMS)`、`[校验](</项目目录/本轮输出/SHA512SUMS>)`。支持 `CHECKSUMS`、`MD5SUMS`、`SHASUMS` 以及 SHA-1、224、256、384、512 对应的 `SHA…SUMS` 名称。文件仍须是允许目录内的常规文件，普通聊天链接和行内代码推断沿用原有扩展名规则。工作清单中的校验文件可作为纯文本预览，也可定位原件或快照。归档和预览只读校验文件本身，不会根据其中的路径读取其他文件。

归档前先核对清单数量、计划要求、真实路径、文件类型和大小。超限或缺件时不写快照。通过预检后逐件暂存，在账本写入时只发布本次实际绑定的快照。重试被新轮次取代或补件遇到并发验收时清理本次暂存件。账本写入失败时只回滚本次新建的文件，既有快照不覆盖、不删除。修复前已留下的文件不做批量清理，以免误删其他事项或历史版本仍在使用的快照。

手动添加文件时，桌面端先调用 `artifact-source` 核对工作目录、项目目录、文件真实路径和待验收结果 ID。核对不写入交付物。确认时 `artifacts` 再次解析，来源或交付已变更时要求重新核对。工作目录与项目目录不同时，非交互调用需提供原件的真实绝对路径。待验收时也可用本轮交付目录内文件的绝对路径补件。归入项目不会扩大文件收录范围。

### 预览正文与清单的对应关系

打开或刷新已验收快照时，使用本次预览读取的字节核对验收摘要。一致时显示「已验收快照」。不一致时释放本次预览，阻止显示被改写的内容，恢复文件后可重试。仅有验收版本、没有摘要的旧记录仍可打开，并显示无法核对的提示。

成果正文和行内代码中的别名，在点击后用主进程返回的真实路径匹配本轮清单的来源。每次刷新都重新解析。路径指向其他文件时，原来的验收标记失效。同名、内容相同或仅大小写相似都不足以确认来源。

[本地预览服务](../desktop/main/app/local-file-preview.ts)先检查相邻资源的真实路径和类型，再按主文件的规范路径或打开文件的设备号、文件编号和创建时间识别同一主件。即使编辑器通过替换文件保存，主文件路径仍对应本次预览的正文。请求其他 HTML 时主进程通知所属窗口撤下核对提示，页面脚本不能恢复提示。切换到源码会显示原主件，再切回预览会重新打开该主件。

本地预览参考 Orca 的[分块文档读取](https://github.com/stablyai/orca/blob/c8fecc7869c364120d9b0c0b45bdf128e4a5a538/src/main/browser/document-preview/doc-preview-ranged-read.ts#L150-L235)。聊天中的本地文件、事项原件和快照共用[读取接口](../desktop/shared/files/local.ts)。检查链接时只核对路径、文件类型和可读性。单次读取最多 384 KiB。超过一块的文件只返回预览 ID、大小和格式等信息，不按文件总大小拒绝打开。

- HTML 主件、相邻资源和图片通过受限的 `beings://preview` 响应流按需读取。只有 HTML 入口允许加载限定目录和类型的相邻资源。
- 参考 Orca 的[文件内容检查](https://github.com/stablyai/orca/blob/e952afb840c00f47c0d1d41d6c1fb78661e0d15b/src/main/filesystem/local-file-io/filesystem-file-content-inspection.ts#L20-L74)，打开文件时优先使用专用预览。其余候选文件和已下载的聊天附件用[前 8 KiB 判断文本编码](../desktop/shared/files/text-preview.ts)，按 UTF-8 或带 BOM 的 UTF-16 LE/BE 显示。未知后缀的内容只显示原文。只读预览可打开无后缀文件，交付清单的文件识别和归档规则保持不变。
- 大文本与 HTML 源码每页约 64 KiB，可按页码直接读取，优先在换行处断开，保留完整的 UTF-8 字符、UTF-16 代理对和 CRLF。PDF.js 按可见页面请求字节范围。
- ZIP 只读目录，DOCX 另读正文。完整读取和分块读取共用[正文解析器](../desktop/renderer/preview/lib/local-archive.ts)。当正文含插入、删除或移动修订时，预览显示修改后的内容，并提示打开原件审阅。移动的文字只在目标位置显示，已标记删除的表格行整行跳过。预览不会接受或拒绝修订。XLSX 和 PPTX 根据目录筛选预览所需的部件，再交给现有解析器。保留解压、条目数和渲染预算。
- [PPTX 预览](../desktop/renderer/preview/pptx-runtime.ts)按演示文稿顺序读取每张幻灯片根元素的 `show` 属性。封面和预览从第一张可见页开始，顺序翻页跳过隐藏页，页码和总数沿用原稿。如果下一页隐藏，状态栏会提前说明将跳到哪一页，或提示剩余页均已隐藏。全隐藏时先显示提示。要检查隐藏页，在缩略图栏选择标明“查看隐藏”的页码，正文只在大图显示。重新打开后恢复默认浏览。运行 `node tests/home/home-file-formats.mjs` 检查导航和封面。
- 仅在需要核对验收摘要时分块扫描完整文件。大文件的每次读取都检查长度和修改时间。文件原地改写后停止本次读取并提示刷新，避免不同版本混在一起。

预览 ID 只属于发起请求的窗口和当时的主页面。关闭预览、刷新、重载主页面、渲染进程退出或销毁窗口时释放句柄并停止后续读取。最多同时保留 32 个预览。满载时只淘汰本页最早的预览，若全部属于其他页面则拒绝新增。运行 `node tests/preview/local-file-preview-electron.mjs` 检查大文件预览和分页，运行 `node tests/work/work-electron.mjs --work-delivery-preview` 检查验收、导航、刷新及多窗口回收。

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

参考 Orca 的[任务状态转换](https://github.com/stablyai/orca/blob/269d57447edaf64446ad23efeb0083a9c1ed7d6b/src/main/runtime/orchestration/db/tasks/task-status-transition.ts#L20-L48)、[执行回报核对](https://github.com/stablyai/orca/blob/65039e67577f280e1ddf0ec0d2219aac73e49851/src/main/runtime/orchestration/workers/lifecycle/lifecycle-reconciliation.ts#L248-L280)和[正文与附件分开保存](https://github.com/stablyai/orca/blob/65039e67577f280e1ddf0ec0d2219aac73e49851/src/main/bots/items/bot-item-comment-attachment-body.ts#L6-L18)的做法，Town 在写入时核对当前运行，按结果 ID 保存交付的原文与文件清单。执行成功、归档成功和用户验收分别记录。依赖任务只使用已验收版本。

Orca 的 [Profile 数据结构](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/main/persistence/profile-state/database/profile-state-database-schema.ts) 和[文档提交](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/main/persistence/profile-state/documents/profile-state-documents.ts)记录数据域版本及修订号，[任务存储](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/main/runtime/orchestration/db/tasks/task-store.ts)保存执行与依赖，[工作目录布局](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/shared/worktree/paths/orca-workspace-layout.ts)另行记录路径。Town 延续本机 JSON 账本和内容快照，保持配置、业务状态、执行记录和文件目录各自独立。若以后需要多进程并发写入，应先补齐存储版本、修订冲突检查和可回滚迁移，再决定是否引入 SQLite。
