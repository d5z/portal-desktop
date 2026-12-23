# Town Client architecture / 客户端架构

[简体中文](#简体中文) · [English](#english)

## 简体中文

桌面和 Web 共用对话、小镇和一部分界面组件。下图的箭头表示源码依赖方向。桌面页面通过受信协议和 preload 调用宿主，不直接导入主进程实现。

```mermaid
flowchart TD
  Electron[desktop/main/app] --> Features[desktop/main 各功能]
  Features --> Shared[desktop/shared]
  Preload[desktop/preload] --> Shared
  Shell[desktop/renderer/app] --> Chat[desktop/renderer/chat]
  Shell --> Town[desktop/renderer/town]
  Web[web 页面] --> Chat
  Web --> Town
  Chat --> UI[desktop/renderer/shared]
  Town --> UI
  Chat --> Shared
  Town --> Shared
  UI --> Shared
  Server[web/server.mjs] --> Proxy[web/proxy.mjs]
```

### 从哪里开始

| 要改什么 | 先看哪里 | 谁管理状态 |
| --- | --- | --- |
| 桌面启动与本机能力 | [启动组装](../desktop/main/app/bootstrap.ts) · [preload](../desktop/preload/preload.ts) | 各功能的主进程模块管理权限、本地资源和写入 |
| 业务接口 | [协议入口](../desktop/main/app/protocol.ts) · [模型协议](../desktop/shared/llm.ts) | 页面用 `fetch(beings://…)`，主进程处理真实鉴权，保留上游状态与正文 |
| Town 连接 | [本机凭据](../desktop/main/town/credentials.ts) · [共享客户端](../desktop/shared/town/client.ts) | 主进程持有本机密钥和持久化逻辑，桌面与 Web 复用请求协议 |
| 聊天流与重放 | [会话挂载](../desktop/renderer/chat/hooks/use-chat-session.ts) · [会话调度](../desktop/renderer/chat/runtime/scenes.ts) · [流处理](../desktop/renderer/chat/runtime/stream.ts) | 会话拥有运行实例，流实例负责请求、计时和清理 |
| 思考与工具记录 | [轮次活动](../desktop/renderer/chat/models/run-activity.ts) · [工具回执](../desktop/renderer/chat/models/tool-activity.ts) | 每个流实例持有独立记录，界面读取已发布的快照 |
| 设置与连接器 | [设置导航](../desktop/renderer/app/components/settings.tsx) · [连接器目录](../desktop/renderer/connectors/hooks/use-connector-catalog.ts) · [工具开关](../desktop/renderer/connectors/hooks/use-connector-tools.ts) | 各分区管理局部交互，[授权会话](../desktop/renderer/connectors/runtime/connector-session.ts)在切换详情时保留待确认的授权 |
| 事项 | [接口分发](../desktop/main/work/network.ts) · [查询](../desktop/main/work/queries) · [执行](../desktop/main/work/runs) | 查询只读，执行模块负责派发与生命周期，路由处理 HTTP |
| Web 部署 | [浏览器入口](../web/main.tsx) · [服务入口](../web/server.mjs) · [部署方式](../web/README.md) | 浏览器负责页面和本地连接，独立服务负责静态资源与转接 |
| 插件 | [SDK](../plugins/sdk/README.md) · [宿主](../desktop/main/plugins) · [兼容性](../plugins/DSH-COMPATIBILITY.md) | SDK 定义公开契约，宿主校验权限并释放订阅 |

### 模块和依赖方向

- 跨进程协议按功能归入 [chat](../desktop/shared/chat)、[town](../desktop/shared/town)、[plugins](../desktop/shared/plugins)、[work](../desktop/shared/work)、[home](../desktop/shared/home)、[files](../desktop/shared/files) 和 [subagent](../desktop/shared/subagent)。[host](../desktop/shared/host) 维护窗口、系统、工具库和 Portal 的宿主接口。[桌面接口](../desktop/shared/types.ts)组合这些能力，保留设置和快照。功能协议不依赖聚合接口或 IPC 映射。插件作者使用[公开 SDK](../plugins/sdk)，宿主内部的[清单](../desktop/shared/plugins/manifest.ts)和[命令参数校验](../desktop/shared/plugins/agent.ts)独立维护。
- 在同一功能内，页面组合组件，模型持有可跨视图保留的状态。聊天与事项复用[活动视图](../desktop/renderer/shared/components/chat-activity.tsx)，聊天与预览复用[附件下载](../desktop/renderer/shared/components/attachment-download.tsx)和[图片浏览](../desktop/renderer/shared/components/attachment-gallery.tsx)。[模型设置](../desktop/renderer/app/components/model-settings.tsx)由应用壳组合。
- 组件私有样式留在功能内。桌面和 Web 分别从[桌面样式](../desktop/renderer/app/styles.scss)和[网页样式](../web/styles.scss)引入需要的公共样式与 [Town 样式](../desktop/renderer/town/styles.scss)。Web [聊天帧](../web/page.tsx)的消息须匹配当前窗口、来源与会话版本。

### 功能模块与状态归属

桌面壳直接挂载 [React 对话视图](../desktop/renderer/chat/desktop-conversation.tsx)。每次切换会话来源时，壳创建独立的[宿主实例](../desktop/renderer/shared/services/chat-host.ts)，只向当前实例发送导航、设置和预览事件。[ChatFlow](../desktop/renderer/chat/components/chat-flow.tsx) 为消息列表和快速索引提供同一个历史窗口。恢复缓存和加载历史页时保留原有事件，页尾不额外添加分隔符。复制、编辑和打开示例由宿主回调处理。

[交互示例](../desktop/renderer/chat/ui-examples-main.tsx)使用独立入口 `beings://chat/ui-examples.html`，按需加载。桌面主对话不加载聊天文档。Web 通过 `conversation.html` 承载独立会话，并传入示例组件。仅[测试工具](../tests/support/standalone-chat.mjs)临时生成旧聊天文档。

普通短消息按内容收宽。[智能 UI 和工作方案](../desktop/renderer/chat/styles/intelligent-ui/_artifact.scss)从消息行获得可用宽度，操作区空间不足时换行。智能 UI 使用容器查询，不能靠标题撑开外层气泡。改动消息包装时，分别检查[生成中的表单](../tests/intelligent-ui/intelligent-ui-chat.mjs)、[主动推送和音频](../tests/attachments/chat-media-layout.mjs)、[工作卡片](../tests/chat/work-card-flow.mjs)及 [Web 历史回放](../tests/web-styles.mjs)。

智能 UI 生成时先展示可用内容，完成后再显示“带入草稿”。有可见的专用继续按钮时，保留该按钮。展开和查看源码不切换引用对象。输入框从[当前界面快照](../desktop/renderer/chat/models/composer-ui-target.ts)选取最多三项可见值，优先展示与默认值不同的内容。摘要仅供核对，传给模型的完整快照仍按对话与版本隔离。取消引用保留草稿，用户确认发送后才提交。桌面与 Web 从交互示例返回时都保留已有草稿。

首次打开桌面对话时，[迁移器](../desktop/renderer/chat/history/migrate.ts)通过临时隐藏帧读取旧 `beings://chat` 存储，按原账号和会话范围分批复制到桌面源。只补缺失记录，所有事务完成后再标记成功并启动聊天。失败可重试，旧数据保留。打包后运行 `node tests/chat/desktop-history-migration.mjs` 验证离线升级和重启。

参考 DeepSeek Harness 的[客户端目录](https://github.com/deepseek-ai/deepseek-harness/tree/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client)和[状态归属规则](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/AGENTS.md)，Town 在现有进程目录内按功能组织代码。页面组合各部分，局部交互跟随组件，共享状态跟随所属实例。拆分时先确认谁负责创建、更新和释放资源。

| Harness 目录 | Town 对应模块 | 职责 |
| --- | --- | --- |
| `ui-conversation` | [聊天页](../desktop/renderer/chat/page.tsx) · [会话切换](../desktop/renderer/app/models/chat-sessions.ts) · [宿主桥接](../desktop/renderer/chat/hooks/use-chat-bridge.ts) | 桌面壳管理会话选择和历史定位，桌面聊天组件按会话绑定和释放监听。 |
| `ui-primitives` | [Markdown](../desktop/renderer/shared/components/markdown) · [图标](../desktop/renderer/shared/icons/icon.tsx) | 消息和预览复用渲染逻辑。用 `marked` 遍历嵌套链接，用 `lucide-react` 提供通用图标，定制路径按用途存放。 |
| `ui-plugin-manager` | [管理页](../desktop/renderer/plugins/dsh/plugin-manager.tsx) · [详情](../desktop/renderer/plugins/dsh/plugin-detail.tsx) · [安装](../desktop/renderer/plugins/dsh/plugin-installer.tsx) | 管理页协调操作和离开确认，安装弹窗管理来源输入，详情页展示插件能力与配置。 |
| `ui-goal`、`ui-plan` | [目标](../desktop/renderer/work/goals) · [快照同步](../desktop/renderer/work/runtime/snapshot-sync.ts) · [执行会话](../desktop/renderer/work/runtime/session-runs.ts) | 视图持有局部选择，事项实例按 Being 管理快照、执行与草稿，旧请求不能覆盖当前选择。 |

[流解码](../desktop/renderer/chat/runtime/sse.ts)为每个响应创建独立的 `eventsource-parser`，处理跨分块的 UTF-8 与换行符。[读取器](../desktop/renderer/chat/runtime/stream-reader.ts)负责游标和重放。主进程的 [Portal 后台服务](../desktop/main/portal/background.ts)管理启停与回滚，[注册记录](../desktop/main/portal/service-record.ts)、[状态读取](../desktop/main/portal/service-status.ts)、[历史清理](../desktop/main/portal/service-history.ts)和 [Windows 服务命令](../desktop/main/portal/windows-service.ts)各自独立。

Windows 的[前台进程管理器](../desktop/main/portal/supervisor.ts)和[后台脚本](../desktop/main/portal/runner.ts)在每次启动引擎前清除上一次的 `.portal-ready.json`。这样，轮询不会打开即将被替换的旧文件。客户端只接受 PID 和本次启动随机值都匹配的就绪记录。启动检查期间退出由当前启动流程处理，已经运行的引擎退出后才由守护程序安排重启。Home 自动启动失败后保留当前 Being 的失败记录，用户可在 Portal 设置中手动重试。手动重试成功、回滚恢复原引擎成功或退出登录时，清除对应的启动失败记录。

### 跨端改动放在哪里

- **桌面 IPC**　[请求和事件](../desktop/shared/host/ipc.ts)约束[主进程注册](../desktop/main/app/ipc.ts)与 [preload 调用](../desktop/preload/ipc.ts)。普通请求复用 `DesktopAPI` 的参数和返回值，文件路径等转换单独声明。主进程核对发送窗口、来源和业务输入。[通知](../desktop/main/app/events.ts)只向页面暴露具名订阅，preload 剥离 Electron 事件。注册订阅的组件负责调用返回的取消函数。见[窗口隔离和清理测试](../tests/app/desktop-events.test.ts)。
- **操作确认**　[主进程确认队列](../desktop/main/app/confirmation.ts)按窗口管理请求。[桌面壳](../desktop/renderer/app/components/desktop-confirmation.tsx)只展示队首，回答须匹配当前请求 ID。关闭插件会话只撤销它的请求。隐藏主窗口、重载或退出时取消队列，释放等待中的安装事务。页面内的确认复用[对话框](../desktop/renderer/shared/components/confirmation-dialog.tsx)，提交前核对当前账号和会话。见[队列测试](../tests/app/desktop-boundaries.test.ts)和[实机退出测试](../tests/app/client-lifecycle.mjs)。
- **Home 云端数据管理**　[资料页](../desktop/renderer/home/components/cloud-data.tsx)按当前 Home 的 `lifecycle.allowed_actions` 和影响预览展示注销与重开。资料库的工作区菜单可以永久删除文件或目录，最近记录中的移除只影响本机历史。电脑菜单可清除云端 Chrome 资料。清理成功提示在 2.5 秒后消失，预约清理状态跟随云电脑状态更新。[写请求](../desktop/renderer/home/services/privacy.ts)按[方法表](../desktop/shared/home/privacy.ts)走 `beings://desktop/v1/me/…`。[主进程](../desktop/main/home/privacy.ts)检查会话、权限、字段和预览版本。202 受理后仅保存按 Home 档案隔离的任务回执，密码不进入持久化队列。[HomeService](../desktop/main/home/service.ts)通过电脑任务接口跟踪电脑注销和重开，文件系统任务按 `lifecycle.operation.id` 匹配。浏览器清理完成且就绪后才可接管。用 `node tests/home/privacy-electron.mjs` 验证隔离的模拟 Home 服务，真实清理联调只用可销毁的专用测试账号。
- **Home 连接器**　[协议表](../desktop/shared/home/api.ts)声明 HTTP 方法、资源路径和允许的 JSON 字段。preload 直接构造 Home 的查询参数和请求正文。[主进程](../desktop/main/home/network.ts)处理预检和访问控制，[连接器](../desktop/main/home/connectors.ts)校验业务字段并通过 HomeClient 发出请求。Network 保留上游状态、内容类型和错误正文，界面单独处理冲突提示。打开授权页和领取本机访问凭据仍用 IPC。
- **会话恢复**　桌面和 Web 复用[目录校验](../desktop/shared/chat/scenes.ts)，检查名称、重复 ID 和当前会话归属。[桌面](../desktop/main/chat/scene.ts)与 [Web](../web/scenes.ts)各自管理存储、旧版 ID 格式及恢复策略。读取失败时保留原数据。
- **随包插件**　[打包清单](../desktop/main/plugins/bundled.ts)由 Forge 和插件宿主共用。安装请求只能按清单 ID 选择受信目录，宿主读取包后核对 manifest，再请求用户确认。见[多插件与身份错配测试](../tests/plugins/bundled-plugins.test.ts)。
- **Town 状态**　[配对模型](../desktop/renderer/town/models/pairing.ts)管理一次弹窗的凭据和取消操作。配对成功先退出忙碌状态，再刷新列表。[工具库](../desktop/renderer/town/models/tool-library.ts)持有本机清单、安装票据和删除确认。Town 和连接器共用安装进度，切换账号时释放旧票据，旧请求不能写入当前清单。
- **Town 外发**　桌面[编辑器](../desktop/renderer/town/models/messages.ts)只把起草要求放入本地对话草稿，已有草稿和附件保留。私信使用明确的 Town ID，旧邮件的显示名只供阅读。[主进程](../desktop/main/town/ipc.ts)按[实际请求](../desktop/shared/town/client.ts)核对发件账号、目标、回复编号和完整正文。确认只对当次文本有效。等待时释放修改队列，提交前重查连接、身份、凭据和请求。取消后保留草稿，结果未知时不自动重发。系统邮件选区只进入本地草稿，邮件和附件由本人在原应用核对后发送。
- **DSH 插件**　[宿主协议](../desktop/shared/plugins/dsh.ts)定义进程消息和配置快照。[本地服务](../desktop/main/plugins/dsh/local-services.ts)校验外部参数后再写配置。插件作者使用的接口见 [SDK](../plugins/sdk/dsh.d.ts)，兼容范围和测试命令见[兼容性说明](../plugins/DSH-COMPATIBILITY.md)。

### 沿一条事件找代码

[输入草稿](../desktop/renderer/chat/runtime/composer-draft.ts)管理输入和附件。切换场景时，输入框、待发附件与发送目标同步切换，历史读取按顺序更新共享游标。附件与发件箱使用同一账号范围。[流处理](../desktop/renderer/chat/runtime/stream.ts)为每个会话持有一份[轮次状态](../desktop/renderer/chat/runtime/stream-turn.ts)。[发送](../desktop/renderer/chat/runtime/send.ts)提交消息后，[读取器](../desktop/renderer/chat/runtime/stream-reader.ts)负责 SSE 与轮询回放。只有当前读取器能推进游标。连接断开后，[等待回复](../desktop/renderer/chat/runtime/reply-wait.ts)仍可通过历史记录找回回复。[停止操作](../desktop/renderer/chat/runtime/stop.ts)处理主动中止。

[消息写入](../desktop/renderer/chat/runtime/transcript.ts)统一处理实时事件、回放和历史恢复，只提交当前轮次的缓存文本。[活动视图状态](../desktop/renderer/chat/runtime/stream-activity.ts)汇总思考和进度提示。[调度器](../desktop/renderer/chat/runtime/scheduler.ts)随会话释放监听和计时器。聊天组件和读取 `@context`、`@scenes` 的[后台窗口](../desktop/main/chat/client-context.ts)共用[缓存范围](../desktop/shared/chat/history.ts)，同一 Being 下的不同已关联账号各自读取自己的记录。

[历史同步](../desktop/renderer/chat/history/sync.ts)在旧服务上先读取最近一页，立即合并原游标及之前的缺失记录，再从原游标补拉。补拉失败时保留原游标和已补回的记录。`history_epoch` 改变时移除旧版已结束的流式回复，清空各场景的表单选择和单次编辑意图，保留在途回复、待发消息和文字草稿。表单和消息块的存储键按版本隔离。未提供版本的服务沿用原键。

流式显示、回放、历史和搜索共用 [Being 回复正文规则](../desktop/renderer/chat/models/being-reply.ts)。当回复开头的 `<thinking>` 块闭合且下一行有正文时，界面只显示正文。用户输入和原始历史保持不变。

[队列界面](../desktop/renderer/chat/components/composer-queue.tsx)管理编辑和焦点。[发送队列](../desktop/renderer/chat/runtime/outbox.ts)按 Being 协调跨会话的发送顺序、附件重试与取消。[本地存储](../desktop/renderer/chat/runtime/queue.ts)只保存尚未确认的消息。[请求层](../desktop/renderer/chat/runtime/transport.ts)并行预取活动流和历史页。[恢复逻辑](../desktop/renderer/chat/runtime/recovery.ts)判定连接状态，按会话区分历史事件和本轮事件。[历史同步](../desktop/renderer/chat/history/sync.ts)管理分页、游标和缓存。[本地记录](../desktop/renderer/chat/history/history-cache.ts)按账号和历史版本隔离。用户确认后，旧库只向一个账号补入缺失记录。版本变更后从头同步，按搜索结果定位消息时保持增量游标不变。[历史合并](../desktop/renderer/chat/history/reconcile.ts)把本地回显与持久化消息配对。探测失败时，保留当前流的恢复机会。

以聊天工具回执为例。实时事件与重放事件进入同一个 `applySceneEvent`。流实例把 `tool_result` 交给 `RunActivity`，由 `completeToolActivity` 匹配调用标识。仍有并发工具未结束时，界面继续显示执行状态。回复结束只会结束思考记录，未收到结果的工具仍待确认。

修改回执匹配时从[工具测试](../tests/chat/tool-activity.test.ts)开始。修改快照或恢复时看[活动记录测试](../tests/chat/run-activity.test.ts)和[流式恢复测试](../tests/chat/chat-activity-recovery.test.ts)。界面行为在 `pnpm run build:chat` 后用 `node tests/chat/chat-sessions-electron.mjs` 验证。

### Agent 任务运行时

[构建脚本](../scripts/prepare-portal-runtime.mjs)按[锁文件](../scripts/portal-runtime/lock.json)核对解释器和 Python wheel 的 SHA-256。Python 3.12.14、Node.js 24.22.3 和 Python 依赖版本与 DeepSeek Harness 的 [primary-runtime](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/scripts/primary-runtime/lock.json) 一致，随包保留[上游许可](../scripts/licenses/deepseek-harness/LICENSE)。客户端和 Pi 各有一份 pnpm 锁文件。打包后，插件安装、Kit、受管执行器与任务环境使用同一版本的 pnpm。插件安装分为读取清单和用户批准后的可选构建两个阶段。

[主进程](../desktop/main/portal/task-runtime.ts)按运行时 ID 部署到用户目录下的 `portal-runtimes`，保留旧清单的读取能力。运行时内的 `runtime.json` 记录 Python 分发包版本、Node、pnpm 和 Pi 入口。[内置执行器配置](../desktop/main/portal/config.ts)向 Pi 说明可用工具。导入的自定义配置和用户已有的附加提示保留原值。

前后台 Portal 和工作区 MCP 的搜索路径优先包含内置解释器。[启动环境](../desktop/main/platform/runtime-environment.ts)清除宿主的 `PYTHONHOME`、`PYTHONPATH`、`PYTHONEXECUTABLE`、`PYTHONPLATLIBDIR`、`NODE_OPTIONS` 和 `NODE_PATH` 等覆盖项。`portal_exec` 仍优先使用项目的虚拟环境和本地命令。主对话在 Portal 已连接时才提示可用的内置工具，执行仍受当前权限限制。[Kit 安装器](../desktop/main/kits/install.ts)使用内置 Python 创建虚拟环境。第三方依赖可能需要另行下载。macOS 使用应用包内的隔离 Python 识别旧服务并恢复崩溃后残留的 Portal。Windows 构建保留 [libuv 补丁](../scripts/portal-runtime/libuv-appcontainer.patch)以支持 AppContainer 管道。沙箱中的 [pnpm 启动脚本](../scripts/portal-runtime/pnpm.cmd)先调用 Node 原生 realpath。若 Windows 拒绝查询完整路径，只在 Portal 已确认的工作目录内逐级检查路径，遇到符号链接或不可访问的目录就停止。Windows 沙箱下的 pnpm 使用项目内的 `node_modules/.pnpm-store`，避免从共享存储创建指向项目的目录链接。构建时给随包的 pnpm 加入适配，让沙箱内生成命令入口时也使用同一套路径检查。

[Kit 运行时](../desktop/main/kits/runtime.ts)在 Unix 上通过用户目录的 `kit-runtime` 链接定位随包解释器，启动桌面端时更新链接。Windows 通过 Portal 的搜索路径解析通用命令。应用位置改变后，即使旧副本仍在，桌面端也会迁移有安装收据且精确指向上次随包解释器的命令。对使用该解释器创建的 Kit 虚拟环境，只更新 `pyvenv.cfg` 和对应的解释器链接，保留已安装的依赖。独立虚拟环境、其他命令和无收据的导入项保持原样。单个 Kit 写入失败时继续迁移其余项，并在本地连接配置中保留旧解释器的定位信息，供下次启动重试。

### 桌面审批和文件交付

受管引擎从桌面注册文件所在的私有配置目录派生权限库。前台和后台共用一个 SQLite 写入方，按账号和 Being 隔离。Home 使用账号标识和端点。直连没有独立账号标识，换凭据后不复用旧授权。桌面主进程经 [具名权限接口](../desktop/main/portal/permissions.ts) 核对进程、启动代次和主体。页面不持有本机服务凭据。当前需先启动支持权限库的受管 Portal。

桌面端启动前台和后台 Portal 时统一使用受监督的执行策略。旧配置中的全局模式和签名不参与决策，下次保存时移除。单次批准只关联当前申请，后续排队请求仍需各自的答复。命令工具不提供宿主提权选项。无法落实逐项权限的外部执行器允许同步和查看会话，执行开关仍保留用户选择。

权限专项持续以《Portal 权限概要设计》v1.0、《Portal 权限详细设计》第三版和 2026 年 12 月 18 日冻结的 UI/UX 为准。变更同时核对用户确认的范围、执行端校验和实际交互。实现说明、测试替身和旧版行为不能覆盖已确认的设计。

新连接没有已有位置时，[主进程](../desktop/main/app/workspace.ts)在当前用户数据目录下排他创建空目录。按权限主体加密保存位置、卷、目录对象及创建时间。受管[引擎](../heart-portal/portal/src/permissions/store/workspace.rs)仅接受一次性创建记录，核对目录本身、对象和空目录后，在同一个事务中登记专属身份与初始编辑规则。配置、凭据和日志保留在专属目录外。改为只读或撤销后不会重新产生默认编辑。原件、其他用户目录和外发不由这条规则授权。命令仍需打开命令开关，并由沙箱核实实际访问范围。目录丢失或被替换时暂停，不自动重建。

更改默认工作目录只影响后续使用默认位置的新任务。要移动当前受管 Pi 任务，打开 [Work 会话信息](../desktop/renderer/work/sessions/task-workspace.tsx)，点「暂停并更改目录」。本机引擎停止当前执行、作废待处理的申请与任务许可，原事项保留。确认停止后才可选择新目录。取消选择不会启动新执行。原目录与新目录的规则、原件和历史交付保持不变。

确认前核对新旧目录、当前权限和交付影响。首版不复制文件、附件或历史对话，只向新会话提交本人填写的剩余步骤。点「在新目录继续」后，[主进程](../desktop/main/work/routes/sessions.ts)只接收绑定当前连接和原执行的一次性选择。随包引擎复核主体、权限版本和目录对象，为同一事项建立新的 Pi 会话和工具根目录。新会话中相对路径指向新目录，按实际操作补齐缺少的权限。目录丢失、同名替换或原操作结果未核实时停止，不能回落到默认目录。外部执行器及独立 Git 工作树不提供此操作。

用 `pnpm run test:subagent-runtime --move-workspace` 检查真实文件、暂停、重启、旧审批和新会话的关联。用 `node tests/work/work-electron.mjs --move-workspace` 检查窄窗、取消和键盘确认。

在「本机权限」中，可向已核验且可读写的专属目录拖放文件或通过选择器复制文件。预加载层从本人操作取得本地路径，页面仅接收名称和一次性复制动作。主进程核对连接、目标和版本，[本机引擎](../heart-portal/portal/src/permissions/store/import.rs)检查源对象、链接、读写限制和现有文件大小上限。先写入私有临时文件并同步，提交前复核目录身份与权限，在目标下排他发布独立副本。同名时保留现有文件，逐项报告未完成原因。导入不新增原件许可、不上传、不自动写回。关闭页面后停止派发剩余项目，已提交的操作不重放。可用 `node tests/app/electron-smoke.mjs --local-permissions` 检查。

从未连接切换到已连接后，聊天顶部提示当前本机、Being 和工作目录的访问范围。只有引擎确认当前工作目录是专属目录且有效权限为可读写时，才提示默认读写。跳过、打开和关闭设置不写授权。恢复已有连接不重复展示。

[本机权限](../desktop/renderer/app/components/local-permissions.tsx)统一从设置侧栏进入。工作目录权限只在这里设置。聊天权限菜单只展示待处理的申请。「文件与文件夹」中的「添加位置」可选择文件或文件夹，选中位置不会直接授予权限。返回执行器时保留选中项。「应用 · 本地」复用应用目录的本地筛选。命令开关沿用已保存的执行配置。单独切换时，桌面前台通过已认证的本机权限通道更新当前引擎和崩溃重启参数。后台服务仍需重启以更新启动参数。有未保存的连接配置时，先处理原草稿。单独修改文件授权不重启 Portal。

工作目录来自已保存的配置。主进程追加当前主体已配置的位置，包括禁止访问的目录，不枚举系统常用目录和继承权限的子项。通过「添加位置」手选的资源临时加入，按对象标识去重。主进程只接受本次列出的主体和资源标识。打开页面、取消选择和仅查看状态均不写入规则。资源已被同名替换或无法核实时，显示不可用。受管引擎校验对象及规则版本，明确禁止优先于允许。目录规则不授予系统权限，也不取消工具自身的工作目录限制。

权限首版仅修改客户端，服务端零修改。复用现有 Home、Relay 和回执协议。用户任务中能独立完成的部分继续处理。不能可靠关联、授权或核实的步骤保留原任务，提示用户提供必要资料、本人操作或核对结果，不自动换账号、改用浏览器或重发。

本地和云端应用详情共用[应用权限开关](../desktop/renderer/shared/components/app-permission.tsx)与[工具列表](../desktop/renderer/shared/components/app-tools.tsx)，支持搜索、逐项启停和「全部开启」。关闭应用保留工具选择。云端按当前账号刷新应用权限与工具状态。本地 Kit 按当前 Being 和安装项读取权限，已安装的 Kit 默认延续原工具范围，应用总开关保持原值。自定义 MCP 服务仍按服务管理。

本地引擎对照完整安装清单和权限版本，在同一事务中保存一组工具的选择。只将应用和工具均已启用的操作注册到可调用清单，旧审批在变更后失效。同一 Kit 的工具共用进程，刷新权限可能中断该 Kit 的在途调用。已提交的操作需核对结果。清单没有可靠的只读标记，重新开启工具前说明可能修改数据或联网，批量只确认一次。内置子代理沿用已有工具范围。用 `node tests/connectors/connectors-local-kit.mjs` 和 `node tests/portal/permissions-packaged.mjs --local-tools` 验证显示、保存、撤权与实际调用。

「本机权限 → 云端应用」使用原有应用目录的云端筛选。云端开关影响使用该安装的所有设备。[账号权限](../desktop/renderer/connectors/components/account-access.tsx)与连接状态分开呈现。Home 的 `being-access` 按安装项写入。只有账号与有效安装项一一对应才显示独立开关，多个账号共享安装项或同一账号关联多个安装项时说明原因。[保存前](../desktop/renderer/connectors/hooks/use-connector-tools.ts)重读账号、安装项和当前 Being 权限，核对绑定和版本，再用 `expected_revision` 提交。关闭保留连接与各工具的设置，重新连接不自动授权。暂停中可以停用操作。查看详情和重新开启账号使用权限均不会自动开启消息收发。

[聊天中的工具申请](../desktop/renderer/chat/components/connector-card.tsx)说明使用账号、读写能力和持续范围。只在原服务支持独立启用时提交明确选择的工具。写入前重新核对当前主体、会话、安装、连接、契约和卡上展示的读写范围，使用已有请求标识。即使版本不变，读写范围改变也不提交旧选择。逐项匹配唯一回执，再只读核对真实状态与读写范围。收到完整回执且均可用时，仅原对话仍有效的最新请求可以接续一次。回执缺失后查到已启用时由用户决定是否继续。状态未明只提示核对，不重发请求。用 `pnpm test tests/connectors/client-authorization.test.ts` 和 `node tests/connectors/connector-card-recovery.mjs` 验证。

「已启用的操作」仅展示 Home 的 `connector-tools` 中属于所选连接且已启用的操作，含服务默认开启的工具。停用与工具列表共用一次保存，绑定 Being、安装项、连接、组件、工具、契约摘要与操作版本。Home 当前没有按资源和去向管理长期规则的接口，不能将工具启用推断为对资源的长期允许，也不能将本机文件授权归到同名应用。运行 `node tests/connectors/connectors-navigation.mjs`、`node tests/connectors/connectors-credentials.mjs` 和 `node tests/connectors/connectors-network-electron.mjs` 验证账号隔离、并发保存与网络协议。

[本地工具权限](../heart-portal/portal/src/tools/local_access.rs)由受管 Portal 读写，应用的本地分类和工具库详情共用[逐项开关](../desktop/renderer/town/components/local-tool-access.tsx)。命令执行独立控制。Kit 使用生效的安装目录、目录对象、安装凭据摘要和清单；自定义 MCP 服务按工作区、服务名、目录对象、命令及排序后的环境配置核对。配置摘要只用于本机比对，页面仅接收不透明标识、名称、状态和工具说明等展示数据。主进程按本机路径格式统一权限清单中的目录分隔符，应用详情按目录、名称和版本匹配开关，保存时仍由引擎核验安装身份和权限版本。应用页按本机安装目录合并「已添加」卡片，目录项只有与安装凭据唯一匹配时才能展示该安装的权限。手动安装及目录未收录的 Kit 使用本机记录进入相同的详情页。自定义工具有配置时才显示。未登录时仍可从「本机权限 → 应用 · 本地」管理本地工具。

每个权限主体按 Kit 目录和自定义工具工作区分别迁移。首次完整扫描时，旧开关关闭的已有项目逐项记为关闭；原值开启时保留单项选择。写入和迁移标记在同一事务内提交。扫描或持久化失败时不发布新权限，下次重试。迁移完成后，新项目默认可参与任务，已有选择对应的安装身份改变时需要重新开启。独立启动的 Portal 沿用原有配置。

关闭命令时，当前引擎拒绝新命令和标准输入，作废尚未提交的审批，并尝试终止正在运行的命令。前台保留原进程管理器，仍可使用 `portal_process` 列表、轮询、日志和停止操作。停止请求以受管子进程的退出记录为准。只发出终止信号或连接中断时，退出状态仍未确认。已经写入或发送的内容可能生效，先核对目标再决定是否重试。

文件操作在取得目标写锁后以及提交前核对当前权限和会话，任务修改和追加在最后提交时核验原决定。云端账号的授权版本用于客户端比对，不改变 Home 请求字段。工具授权前复核当前 Being、账号、安装、工具契约和版本。聊天卡片在回执后回读状态，权限版本变化时不自动继续。

查看清单和开启开关不启动进程。受管 Kit 的按需启动与该次操作共用一次确认，卡上显示应用、操作、说明和按清单转换后的参数。拒绝不启动，确认后复核安装、开关版本和可用性。自定义工具由任务申请 `portal_tools_reload`，批准后仅注册开启的服务。已注册工具和 Kit 共用执行授权，执行前核对注册契约。两种期限均匹配同一工作区、安装与开关版本、操作、工具契约及规范化后的完整参数。工具进程本身仍可能读写其他文件和联网。关闭应用或工具会使原许可失效，重新开启也要重新确认。停用时移除相应路由并尝试终止进程。等待发送的请求取得写锁后复核连接，已提交的请求失去回执时提示核对目标。原审批绑定安装身份与选择版本，关闭后重新开启也不恢复旧请求。启用工具不授予文件权限，不替代实际调用审批。打包后运行 `node tests/portal/permissions-packaged.mjs --local-tools` 验证迁移、工具发现、审批、停用和重启。

[屏幕与控制、音视频、系统应用](../desktop/renderer/app/components/device-permissions.tsx)共十项，默认关闭。设置侧栏的「权限」打开「本机权限」页。开关只决定能否申请，不调用设备或申请系统权限。已保存的操作授权仅在存在记录时显示。受管桌面不公布或执行旧版截图工具。

主对话和内置 Subagent 共用[设备工具清单和执行检查](../heart-portal/portal/src/tools/device_tools.rs)。每个公开工具仅对应一项权限。平台和当前开关共同决定工具、参数和说明。键鼠控制用 `portal_input_control`，截屏用 `portal_screen_capture`，录音、录像和各类手选文件也分开。模型不能通过改参数跨权限操作。旧的混合工具名只在内部通信和历史记录中使用。

对话提交或任务说明中明确点名的设备工具、原生动作进一步限定本次申请，不能据此授予权限。主对话注册和内置任务启动时，本机引擎从同一清单识别提交摘要或任务说明中点名的工具和动作，读取当前主体的权限开关。即使关闭的工具未发布、模型没有发起调用，客户端仍在对应的用户消息或内置任务请求下方显示已关闭的权限和「前往权限设置」按钮，不在窗口顶部另行提示。设备标识兼容聊天编辑器对下划线的 Markdown 转义。主对话用本地消息编号，内置任务用执行编号，按当前主体和会话隔离。提示可单独关闭，开启权限后移除对应提示。用于定位消息的本地请求头不转发到服务端。提示仅用于说明，不改写模型回复，不开启权限，也不自动重试。引擎在弹卡前检查最新开关和请求范围。关闭、拒绝、参数冲突、失败或结果未核实时，本次提交或本次内置任务执行停止后续设备申请，包括换工具重试。重新发起的请求独立核对。

[原生操作](../desktop/main/portal/native-task.ts)通过已有的本机工具通道绑定当前聊天提交或正在执行的内置任务。每次调用只接受一种操作，模型不能指定窗口句柄、全局坐标、按键序列、账号、日历、清单、联系人、邮件、笔记或照片标识。[任务卡](../desktop/renderer/app/components/native-card.tsx)展示原请求和使用范围，用户确认后才在本机取得候选。设备申请与普通授权共用「拒绝」按钮。拒绝后不再重复申请，设备开关保持不变。右侧按钮说明具体动作，整屏截图须每次确认。正在控制时可停止，长期授权复核时可取消。重名无法区分时不提供该目标。目标标识仅本次申请有效。锁屏、休眠、撤权、关闭、提交结束、超时都终止申请。只把必要状态返回工具，数据进入原会话草稿，由用户决定是否发送。

- Windows 的[窗口辅助程序](../desktop/main/portal/windows-desktop.cs)只处理一次选择。指定窗口使用 PrintWindow，核对进程、启动时间、线程、窗口、标题和边界，失败时提示手选截图。矩形区域通过同一屏幕捕获权限申请 `captureRegion`，不接受模型坐标。确认后临时隐藏主窗口，用户拖动框选，松开后仅采集选区内可见画面并放入当前草稿。Esc、右键或失焦取消，不回退整屏。整个屏幕另行确认，使用当前虚拟桌面全部显示器，含通知及其他窗口。均不保存到磁盘。
- Windows 控制在用户选定窗口并逐次允许后，从客户端自动激活该窗口。已最小化的窗口可以选择，只有在允许后才还原，核对原窗口身份后使用还原后的范围。窗口截屏仍排除最小化窗口。系统未能激活时，原授权卡提示手动切换，沿用同一请求和目标。切换到其他窗口则暂停。托盘显示目标、暂停和停止。核对焦点、命中位置、安全桌面和用户接管。前台文档可通过 UI Automation ScrollPattern 单次滚动或翻页。Windows 多行文本框和富文本框按编辑消息和文本选择能力识别，窗口内须有唯一可用的编辑区。编辑区可以由同一进程的其他线程管理，执行前分别核对窗口和编辑区的线程、归属及焦点。支持在该控件内滚动、翻页、按核准位置定位光标或在光标处插入单行原文。通过空文本范围定位，避免触发链接。执行后比对实际光标与核准位置对应的文本范围，无法核实时不报告成功。没有可选窗口时可在原卡片重新检测，需重新选择并明确允许。两步独立确认。条件不足时交由本人处理，暂停后需重新选择。禁止覆盖选区、全局输入、快捷键、按钮点击和提交。结果不确定时请本人核实，不重放。
- macOS 的[日历适配](../desktop/main/portal/macos-calendar.m)使用桌面进程的 EventKit 许可。设置只查询状态，不弹窗或列出日历。任务中按需请求读取所需的系统权限，只有添加权限时不可读取。列表只在用户同意后获取。由本人选择账号、日历和本地日期，重新校验日历身份及本机时区，按当地连续两天的日界线读取重叠日程。草稿仅含标题及时间。不写日历或发邀请。系统允许不产生长期任务授权。
- macOS 提醒事项使用独立的 EventKit 权限，按已选账号、清单和本地日期读取当天到期的未完成项，仅将标题及到期时间放入草稿。通讯录由[系统选择器](../desktop/main/portal/macos-contact.m)返回用户手选的单个邮箱地址，不列出整本通讯录，不创建或发送邮件。
- macOS [邮件与备忘录](../desktop/main/portal/macos-selection.m)分别使用系统自动化权限。只有已打开并能确认身份的系统应用才可用。设置查询状态时不唤起应用、不请求许可、不取选中项。任务卡先说明系统允许的控制范围和本次只读限制。用户先在对应应用选中一封邮件或一条未加密的笔记，再点「核对当前选择」，必要时在系统中授权。卡片展示账号、邮箱或文件夹、日期、时区和标题。本人确认后才读纯文本，读取前后核对选中对象、权限及可用版本信息。更换对象应重新核对，旧选择立即失效。没有搜索、读取附件、保存到邮箱、修改或发送操作。
- macOS 13 起使用[系统照片选择器](../desktop/main/portal/macos-contact.m)单选，不申请相册权限。只把选定图像的像素按方向生成静态 JPEG 副本，不附带原文件名、位置或视频。受附件大小限制，大图可能缩小。取消后丢弃回调。无法使用原生选择时仍可在对话中手选文件。


系统应用沿用本机权限主体和版本。[授权卡与管理入口](../desktop/renderer/app/components/app-grant.tsx)共用操作范围。任务中「此任务内允许」和「拒绝」不写长期规则。「始终允许」先展示固定范围、草稿去向与撤销入口，确认后才保存。日历和提醒事项按账号、日历或清单、日期及时区匹配。邮件和备忘录按原生对象身份、位置和可核对的版本匹配。选择目标时使用临时标识。持久化记录只含范围摘要、显示信息和决定，不保存正文、文件路径或任务理由。以后仍需本人选定目标并通过系统权限检查。

手选副本与原生单项读取分开管理。选邮箱地址、照片或副本时，每次由本人重新手选。用户明确只设置权限时，仅对无需读取数据就能说明的手选范围提供三档选择。保存时不打开选择器、不申请系统权限、不执行数据操作。关闭应用隐藏入口并停用已有规则，重新开启后仍需核验。仅已保存的记录可在应用行管理，改回「每次询问」即删除。应用没有记录时只显示状态。

[录制授权](../desktop/main/portal/recording.ts)复用[原审批卡](../desktop/renderer/app/components/recording-card.tsx)。同一次提交、同一来源最多提示一次。用户选择开始后，只检查默认麦克风录音或默认摄像头无声录像所需的系统权限。明确缺少时由本人前往对应隐私设置，返回自动复检。无法判断时才可重新检测。跳过不影响其他步骤。系统允许后复核原请求与权限版本，仅允许当前桌面主窗口的顶层页面向指定来源请求一次。聊天帧、网站和插件不取得媒体许可。系统音频不可用。

录制沿用单次审批的有效期和附件大小上限。点击停止后释放轨道，仅将 WebM 加到原对话草稿。用户自行核对并发送。录制中失焦、锁屏、休眠、关闭、超时、权限版本改变或提交结束时丢弃未提交录制，不自动恢复。设备不可用时可跳过并手选附件。

[受管 Portal](../heart-portal/portal/src/permissions/store/devices.rs)按本机权限主体保存设置。每次修改核对主体与版本，提交后才更新工具清单。系统应用也可走[手选副本](../heart-portal/portal/src/tools/system_copy.rs)。任务工具只接受已开启的应用类别，禁止指定路径。确认后由用户在系统选择器中选择一个文件。日历和提醒事项分别选择单条日程或待办的 ICS，通讯录选择单人 VCF，邮件选择 EML，备忘录选择 UTF-8 文本或 Markdown，照片和截图分别手选 JPEG 或 PNG。选中的是整个文件，包括元数据和内嵌附件。手选副本不连接应用账号或资料库，不能持久授权某个账号、相册或日历。查看或切换不会请求系统许可，也不会复用同名云端账号的权限。

[设备操作](../desktop/main/portal/device-action.ts)需绑定当前聊天提交或内置任务。草稿由用户核对和发送。主对话与内置 Subagent 均不提供读取网页选中文字或主动读写剪贴板的专用工具。用户手动复制和粘贴沿用桌面接口和编辑器事件，不触发设备授权。旧配置中的 browser 与 clipboard 开关在读取时忽略，下次保存时清除。

本机文件检查主体、设置版本、文件和父目录禁令、打开的对象、链接数和大小，仅经本机受信接口交给桌面主进程。文字或所选文件通过[草稿通道](../desktop/main/portal/device-draft.ts)加入原对话，用户可以移除或主动发送。操作回执只返回状态，不将本机内容或文件名交给 Relay。

「网站权限」下的网站规则可独立添加、修改和移除。网站规则仅适用于当前 Being 通过本机 Portal 直接读取的公开网页，包括内置 Subagent 经本机发起的读取，不限制 Being 在云端独立访问网站。按协议、主机和有效端口匹配，子域独立。「每次询问」在每项任务首次直接读取该站公开网页前确认，允许后同任务换路径不重复询问。「始终允许」免去该站公开网页的基础询问。「不允许」阻止本机 Portal 直接读取该站的公开网页。未配置或移除后沿用各入口原有策略。主对话的 portal_web_fetch 与内置 Subagent 的 web_read 共用[直接读取判定](../heart-portal/portal/src/tools/web.rs)，合并同一批次的相同站点，拒绝后同任务不再申请。授权卡确认「始终允许」写回网站设置。内置 Subagent 通过本机工具桥调用 Home 前核对目标，返回后核对可识别来源。普通会话也能直接由云端执行同名工具，桌面只收到事件，无法在访问前拦截。设置页和授权卡均说明这项限制。缓存分页按研究任务和禁止列表隔离。该规则不控制用户手动浏览、上游搜索服务内部抓取或命令和第三方工具自行发起的请求。打包后运行 `node tests/portal/permissions-packaged.mjs --devices`，用隔离配置、剪贴板替身和旧工具请求核对保存、撤权、草稿去向和旧请求拦截。

本机配置只更改工作目录的位置。新增目录预选「只读」，可选「禁止访问」「只读」「可读写」。新增和修改都在点「保存」后生效，点「放弃修改」取消新增或恢复已保存值。「删除」只删除这一条目录配置，不动磁盘内容和子项配置。删除前提示将继承的上级权限，没有上级授权时下次按需询问。工作目录仅保留只读和可读写，不可删除。普通文件仍提供两档和「撤销」，撤销会留下询问规则。标准访问下，主对话和内置 Subagent 共用目录判定。禁止访问直接拒绝，不弹卡。只读允许列目录、读取和搜索，新增、写入或执行离线命令需要授权。可读写范围内的普通操作和离线命令不重复询问。命令开关、上级禁止、子项限制及文件冲突检查继续生效。对配置为只读的目录申请离线工作时，「此任务内允许」不改变配置，「始终允许」确认后将卡片列出的该目录更新为可读写。展开原配置说明可查看原文件位置。主进程从已保存的设置取路径，引擎复核真实目录、卷与对象标识以及规则版本。「更改目录」由主进程打开系统目录选择器，记录本次选择的主体、位置、对象和版本。手动更换位置保留目标原有权限及继承关系，无规则时不新增授权，禁止访问时提示另选。首次自动创建的 Portal 专属目录仍默认可读写。提交前重新核对，启动后再次比较实际工作目录和权限版本。桌面托管的启动环境通过 `HEART_PORTAL_WORKSPACE` 指定工作目录，导入文件的内容不随本机位置改变。本机先把新位置及事务标识写入 `workspace-pending.json`，保留原连接文件与公开配置。受管引擎暂停新位置的文件操作，在 SQLite 事务中核对原有规则并写入位置变更回执。成功后主进程原子替换连接文件。回执丢失或进程在提交期间退出时，主进程读取匹配主体和事务标识的回执。已提交则完成替换，否则丢弃候选。恢复时不重复写入规则。更改目录草稿时隐藏旧目录的权限编辑。原有工作目录和全局模式不自动生成目录授权。明确禁止优先，撤销留下询问，删除单设恢复继承。保存过程中写入失败时暂停该主体的文件许可，须重试原变更。

新建内置执行器任务时，优先使用任务指定位置或项目目录。缺省时采用当前本机工作目录，不据此登记项目。已启动的会话保留原始目录记录。独立任务访问未登记的外部项目时，第一次明确申请的目录经用户授权后作为这次执行的工作目录。相对路径及未指定工作目录的离线命令使用该位置，不修改项目登记或会话设置。工作目录预检只要求读取和进入，创建工作树另查可写。运行 `node tests/subagent/subagent-runtime-native.mjs --work-default-directory` 可验证任务位置、排队及恢复。

标准访问下，设置页决定普通文件和文件夹的读写范围。任务中需要新权限时，在授权卡选择「此任务内允许」或「始终允许」。直接访问未纳入目录授权的普通单文件时，主对话按文件身份、读写范围、任务及权限版本复用决定，参数变化不重复申请。长期选择经二次确认写入同一套文件规则，不授予同级文件。目录离线工作、命令执行开关、敏感文件、冲突检查及来源核对仍遵守各自的范围。授权期限不作为文件权限的选项。

主聊天由[发送代理](../desktop/main/chat/proxy.ts)在发送前登记当前主体、会话和消息摘要。上游请求头携带 `X-Portal-Submission`。受信 Relay 在工具 RPC 的 `params._meta` 回传 `portal_submission` 和 `portal_step` 时按提交和原会话核对。两字段均缺失时，[本机引擎](../heart-portal/portal/src/permissions/chat.rs)仅在已鉴权的原会话里匹配唯一活跃提交，主进程再次核对连接、会话和提交实例。字段残缺、请求重放、来源有歧义、提交已取消或结束时停止。普通目录访问先解析实际工作范围，在同一张卡片展示原任务摘要、目录和读写及离线执行影响。用户的选择同时确认任务与目录范围。并行调用共用待定决定，任务结束后释放。已有长期目录授权时，只确认这次任务能否使用该目录，保留原授权的撤销关系。设置页切换模式不能替待确认的任务作答。应用不要求用户推断调用属于哪条消息。关联本身不授予权限，未绑定上游步骤的网页访问仍不通过网站规则跳过核对。主聊天断流不会重发消息。运行 `node tests/portal/permissions-packaged.mjs --manual-chat` 验证缺字段、拒绝和异常请求，用 --access-mode 核对目录卡数量、授权复用及模式切换。

普通会话和事项入口共用 [Work 权限判断](../desktop/main/work/permissions.ts)。当 Relay 未带关联字段时，桌面端先核对唯一活跃提交、实际发送的任务运行链接和本机事项状态。当前会话内的任务创建、关联任务摘要和进度查询、已确认属于本机内置执行器的派发无需单独确认来源。仅返回本次内部操作的结果，不替其他工具确认来源。需要申请权限或进行业务确认时，在同一张卡上核对当前提交和实际影响。只有用户明确同意才确认来源，拒绝不再触发第二次询问。已有长期许可不能代替缺失的来源证明。若桌面端明确返回未执行，引擎才进入原有来源及资源核对。已执行的操作、取消和错误都不会进入第二次派发。

主对话和内置 Subagent 共用项目范围提示。优先在指定目录或子目录中列举、搜索、构建和验证。仅在用户明确要求或确有外部依赖时扩大范围，访问上级目录和相邻项目仍需独立核权。

Work 在请求审批前先区分静态说明与业务操作。引擎将保留的桌面命令解析一次，通过已鉴权的本机 `work-inspect` 查询[命令定义](../desktop/main/work/commands.ts)。[本机入口](../desktop/main/chat/client-server.ts)与正式调用共用参数解析，只能返回静态说明、规范化后的命令或错误，无法进入业务执行。目录、命令组、动作参数和 `goal.plan` 的编排说明不访问用户数据，不弹出授权卡。`project.create.help` 和对应的 CLI 帮助复用 `project.add` 说明及参数示例。兼容名称只用于帮助，不把未注册的写操作映射为登记。其他无效帮助只返回错误。实际读取或修改仍核权，不能凭名称含有 `help`、一句“继续”或一次点击推断授权。拒绝后同一提交中的相同操作不再弹窗，其他操作独立判断，结束提交时释放拒绝记录。

聊天中明确给出目录的项目登记及目录关联由 [Work](../desktop/main/work/context.ts) 在本机一次核对并提交。引擎通过专用本机命令取得最终结果，不再先申请通用许可或再次派发。点击「此任务内允许」后，同一提交再次请求相同登记时只返回完成回执。「始终允许」需再次核对范围，授权随[项目记录](../desktop/main/work/projects.ts)一起写入，单独显示在本机权限的已保存操作中，可撤销。仅同一主体、Being、工作区、操作、项目、目录对象和目标均匹配时，才可跨提交返回已登记的结果。不能自动创建目录、变更目标、读取文件、执行命令或审批其他 Work 操作。

主聊天的结构化调用、客户端命令和命令行入口均将同一 Work 操作交给 [Work 审批](../desktop/main/work/permissions.ts)处理。相同提交中，重复写请求只返回已完成的回执，重复查询读取最新数据。「始终允许」需要核对范围，按主体、Being、工作区和会话保存，可在本机权限撤销。当前 Being 读取自身的目标、项目、任务、执行进度和交付摘要等事项元数据时，直接由资源处理器校验并返回最新结果。列表、详情及其分页不单独询问，不生成授权，也不确认消息来源。原始执行日志、文件访问、外发和删除仍分别核对。需要授权的事项操作先核对目标是否存在。当前对话内创建事项、查看执行器可用性、启动内置执行器属于任务流程，不单独询问，也不生成长期授权。从事项发起首次开工时，主进程从用户实际提交的待办链接核对任务与派发请求。未关联对话的待办可在该次提交中查摘要并启动内置执行器，引用预览、普通文本和其他会话不取得派发权限。实际读写和运行程序由本机引擎在使用资源时核对权限。外部执行器、备用执行器、外部交接和创建独立工作树仍需核对。派发按实际参与的项目、目录、执行器和独立任务判断，包含并行子任务。执行前再次检查最终执行器，防止任务或项目配置改变后转向外部执行。其他不能合并的操作仅匹配原参数。删除、重试等需单独确认影响。

在同一离线沙箱和工作目录内，普通文件读取、列目录、搜索、新建、追加与不同程序、脚本共用「在此目录离线工作」范围。引擎核对实际工作区和目录对象，执行前复核授权与命令开关。明确的文件规则、敏感文件、受保护配置、宿主访问和网络访问不从此权限获得许可。主进程核对唯一活跃提交后，同一授权范围不会因上游省略关联字段而重新申请。「此任务内允许」与「始终允许」匹配同一资源范围，后者可跨任务保存。普通文件授权只传递操作和资源信息，文件正文留在引擎用于执行与冲突检查。受保护替换仍核对完整内容。事项整理和派发分别核对。旧版明确批准的整类读取在撤销前仍按原范围生效。

确认编排可沿用同一任务的资源决定。已有对象按提交中的目标或任务引用关联。新方案由主进程签发一次性标识，只随对应的本机回复交给用户确认，主进程在同一连接、同一会话的下一次确认提交中消费，不转发给上游。创建目标核对此次本机保存的编排引用和目标名称。引擎保留已选目录及其对象身份，子代理按实际目标匹配同一范围，仍独立解析相对路径。消息来源确认和写入回执均留在原提交。新任务、失配或重启后重新按有效权限核对。运行 `node tests/portal/permissions-packaged.mjs --work-review` 检查跨入口复用、变更目录、重启和撤销。

[操作授权](../heart-portal/portal/src/permissions/operations.rs)用于已核实的本地应用调用及有明确范围的读取。引擎先解析操作和参数，再结合活跃提交发起一次核对。任务内决定由当前执行及其委派共享。只有选择「始终允许」并二次确认才跨任务复用，按本机、Being、会话、工作目录身份和操作范围匹配。持久化只保存范围摘要和上限，不保存入参、网址或结果。更改网站权限使原网页许可失效。并发申请共用决定，每次调用仍实际执行。旧客户端的单次同意不升级为任务许可。缺少可信关联且只有一条活跃提交时，授权卡同时展示原请求。已有许可不能证明本次调用的来源，歧义或过期不执行。

- 未配置站点规则时，匿名 `portal_web_fetch` 按完整网址和实际响应字节上限匹配，相同或更小上限可复用。更换路径、查询参数或提高上限须重新确认。明确禁止的网站优先，同源跳转和公网校验照常执行。拒绝扩大范围后仍可使用原先允许的上限。
- Work 读取本对话的事项列表、任务摘要、执行进度及交付摘要时直接读取最新数据。跨对话汇总、任务要求、直属子任务列表和子任务摘要仍按各自范围核对。对话关联以本机来源、派发和启动记录为准。范围外的任务按具体对象核对。查看卡使用任务、项目或目标名称说明范围。明确保存的查看权限按审批卡列出的范围复用。
- 运行 `node tests/portal/permissions-packaged.mjs --task-reads` 验证最新数据、变更对象、拒绝跳过、手动关联和新提交。桌面 Pi 的 Home 网页工具继续使用原有通道。

受管 Work 通知和内置执行器结果在[本机权限库](../heart-portal/portal/src/permissions/store/callbacks.rs)按主体、事件登记提交，使用目的地址和请求正文的摘要比对原版本。不会保存请求凭据。重启、重复提交和相同事件的不同版本不再发出。2xx 只表示服务受理。明确拒绝、无回执和任务完成分别显示。已发出后超时、断线或状态不明，回到原对话和 Work 核对，不自动重发。只有本机预检明确未发出时可继续等待原通道。独立云端任务或外部邮件的结果若无可验证依据，由用户在原账号核对。

受管 Pi 的新建、复制、读取、列目录、搜索、追加、编辑和覆盖通过工具桥关联任务与原调用。审批中断后，原任务释放执行名额并进入等待授权。权限菜单、子任务详情及 Work 执行会话输入框上方可重开申请。待处理项由 Work 直接读取，按任务编号匹配并提交申请编号、版本，不依赖聊天页挂载。查询进度不会批准文件请求。`run.status` 的启动回执和 `execution_status` 分开返回，`waiting_approval` 表示暂停，区别于等待空位的 `queued`。任务摘要、待办及执行历史同步反映暂停状态。引擎复核原任务、权限版本、路径对象、截止时间和操作参数。普通授权等待可用名额，受保护文件覆盖须即时确认。目录枚举和搜索跳过受限子项。截图需本人选择目标。外部工具按已核实的操作范围授权，禁止借助旧全局允许跳过受管检查。

普通对话的「此任务内允许」和「拒绝」以本机登记的当前消息为限。查询本对话关联任务的进度不触发目录授权，也不能替其他任务批准申请。目录离线工作的决定按主体、会话、工作区、工作目录及其对象标识核对。首次询问列出适用目录、读写和离线程序执行范围。范围内的普通文件操作、搜索和离线命令共用决定，普通消息结束后失效，不自动授权已挂起的任务。用 `node tests/portal/permissions-packaged.mjs --work-review` 检查切换消息、拒绝和保存的区别。

主对话与内置子代理从同一份本机工具清单取得设备能力，执行时共用设备开关、来源核对和逐次确认。主对话绑定当前消息，内置子代理绑定运行中的任务和来源对话。随包引擎按操作声明和校验设备参数。请求携带的 `place` 仅用于核对实际启动名称，不参与选择目标窗口。忽略该工具未使用的空占位字段，保留有效的零坐标。缺少必填值、目标不符或附带其他操作参数时，在请求授权前拒绝。任务结束后，设备请求失效。截屏等采集结果只进入来源对话的本机草稿，工具回执仅返回处理状态。桌面端继续停用旧截图接口。运行 `node tests/subagent/subagent-runtime-native.mjs --device-tools` 可用本机引擎与 Pi 验证两条路径，模型、授权交互与设备采集使用测试替身。

权限设置把保存结果和错误状态保留到渲染时再翻译。授权卡的操作说明由主进程按当前语言生成，文件名、路径、工具参数和外部工具说明保留原文。主对话和内置子代理的执行记录共用 [权限反馈](../desktop/renderer/shared/lib/permission-feedback.ts)，优先读取引擎的失败码。仅提供文本的设备回执和历史错误在展示层兼容，原始错误可以展开核对，展示文案不参与授权判断。运行 `node tests/portal/permissions-packaged.mjs --permission-language` 核对切换中英文后的权限页、设备授权和目录授权。

桌面普通授权卡由 [ApprovalDialogs](../desktop/main/chat/approval-dialogs.ts) 发布到唯一的 [ToolApprovalDialog](../desktop/renderer/app/components/permissions.tsx)。单项与批量共用同一按钮区。普通授权卡左下角的「标准访问／完全访问」与「本机权限」共用[访问模式设置](../desktop/renderer/app/components/access-mode.tsx)。切换范围是当前 Being 在这台电脑上的所有任务。开启完全访问仍需确认风险。只有受该模式覆盖的文件或命令请求能据此继续。应用工具、网页读取和事项操作保留各自的授权决定，切换模式不会替用户同意或拒绝。来源核对、设备专用交互、业务确认及长期授权的二次确认不提供模式切换。[授权选项](../desktop/shared/security.ts)同时用于显示和答复校验。统一申请目录范围时按目录授权能力显示「此任务内允许」与「始终允许」，不要求每个文件支持单独保存。分别设置时逐项核对范围。授权卡显示「拒绝」，默认操作为「此任务内允许」。可保存的普通卡和系统应用共用[两档下拉按钮](../desktop/renderer/app/components/allow-options.tsx)。选「始终允许」后才进入「确认保存长期授权」，返回后仍可拒绝。返回不保存也不执行。设备专用交互、不可保存的单次确认和删除等影响确认保留各自的含义。

同一个目标或任务从编排进入确认时，本机权限层根据实际提交的引用关联这两条消息。仅同一主体、同一会话紧接着对同一对象的确认或继续可以沿用目录决定，仍核对目录身份和权限版本。来源核对、单文件许可、调用回执和相对工作目录均不转移。与本次编排关联的内部流程不要求用户核对任务编号。登记已指定的现有目录不会授予文件访问权。成果文件须已有读取权限才能复用授权。通过 `node tests/portal/permissions-packaged.mjs --access-mode --work-plan` 验证授权卡和复用范围。

内置任务的目录授权以这一次执行为限。主对话和内置任务首次访问外部项目时，即使先读文件，也会在目标的真实父目录中核对当前消息或任务说明明确指定的文件夹，供用户确认。任务文字不会直接授予权限。未明确文件夹时使用登记项目、结构化目录请求或命令工作目录。批量读取外部项目时可提议能覆盖这批读取的已请求目录或所读文件的直接父目录。不会仅从单个文件名或命令正文推测授权。支持保存的授权卡将「此任务内允许」作为默认按钮，旁边的下拉菜单提供「此任务内允许」和「始终允许」，保存前仍需核对范围。与主对话一样，用户只需核对目录、离线读写及运行程序的范围。选择「此任务内允许」后，同一主体、会话、任务、目录对象及权限版本内的列目录、读取、搜索、新建、追加与离线构建共用决定。工具名称和调用编号不参与授权匹配。敏感文件、受保护配置、跨目录复制和单独设置的规则仍分别检查。任务结束、重试或重启不恢复临时许可。

复制时先确定目标父目录，再核对来源与目标。普通文件的来源已有读取权限、目标已有新建权限时无需重复授权，仍须排他创建。前一个复制创建了缺失的目录时，旧挂起请求只能在手动继续时刷新快照，并需要新的决定。原父目录、来源或目标变化时仍阻止执行。

Windows [离线沙箱](../heart-portal/portal/src/windows_sandbox.rs)按子项在前、父目录在后的顺序设置对象权限。工作区逐项释放文件句柄，保留文件标识和原描述符用于回滚。共享硬链接不新增授权，不沿目录链接访问外部内容。随包运行时的访问控制缓存与用户授权分开，不能用缓存代替本次审批。大目录准备仍需遍历和保存回滚信息。用 `node tests/windows/windows-sandbox-large.mjs` 验证超过原有 2 万项上限的工作区、敏感文件与链接隔离。

没有绑定项目的内置任务首次使用相对路径或省略工作目录时，可将任务说明中唯一明确的本地绝对目录作为候选。含空格的路径请加引号。目录需真实存在且通过本机权限检查，命令正文不用于确定目录。没有适用授权时需确认后才能访问。

Windows 离线沙箱从启动进程传递系统架构、系统盘和程序安装位置，供原生构建工具选择编译器与链接器。两层进程启动共用[系统变量清单](../heart-portal/portal/src/windows_sandbox.rs)，不继承宿主的 PATH、凭据或用户数据目录。此信息不授予项目以外的目录权限。内置执行器的默认提示建议优先使用原生架构工具、核实实际组件、在 PowerShell 返回原生命令的退出码并核验产物。仅在 MSBuild 文件跟踪器无法初始化时，提示可为当次完整重建关闭跟踪。引擎不改写命令或项目配置。升级仅更新可识别的旧默认提示，保留自定义提示。

主对话及其内置 Pi 子任务共用[桌面端保存的离线工作权限](../desktop/main/work/permissions.ts)。本机引擎提供任务所属主体、原会话、沙箱根目录和工作目录的实际路径及对象标识。项目在默认工作区外时，桌面端按当前主体的登记记录确定最近的项目根目录，引擎核对真实路径与对象。登记本身不授予读写权限。允许项目根目录后，普通文件操作与离线命令切到真实路径仍在根目录内的子目录共用该授权。子目录授权不会向上扩展或覆盖同级目录。批量申请可以统一确认范围，也可以分别决定。单项文件授权和以前保存的窄范围权限不扩大。子任务仅在执行前借用仍有效的授权，排队和重启后重新查询，不在引擎中复制一份长期许可。明确限制、敏感文件、复制、受保护配置及命令开关照常检查。用 `pnpm run test:subagent-runtime --shared-sandbox` 核对双向复用、撤销与重启。

受管 Pi 仅新建文件时遇到同名对象，不读旧内容，不改为覆盖。先补齐缺失权限，再在[原任务回复](../desktop/renderer/shared/components/task-file-review.tsx)、子任务详情或 Work 会话和进度中展示冲突路径及同目录的拟用名称。点「取消交付」只结束这一项，其他步骤保留实际回执。点「另存新副本」时，[本机引擎](../heart-portal/portal/src/permissions/store/conflict.rs)按原主体、任务、申请编号、权限版本和提议序号复核工作目录、目标父目录、权限及新名称。新名称仍被占用时只更新提议，等待本人再次选择。页面不能提交任意路径和内容。提交使用现有排他创建和回执流程，结果未知不自动重写。

[原任务的文件步骤](../heart-portal/portal/src/subagent/approval.rs)按任务保留结果，Pi 接续时只补当前轮缺失的调用回执。聊天、Work 和子任务详情只向当前权限主体展示文件名和处理结果。部分完成时列出已完成项、跳过原因和仍需决定的步骤。聊天链接打开的任务小窗会刷新当前执行状态，在补充说明输入框上方显示原任务的文件申请。未答复的申请点「继续授权」。保存或撤销授权后刷新已打开的任务。读取、列目录和搜索可以查看原对象的当前内容，路径或对象替换会失效，写入及复制仍校验原版本。权限补齐后，打开任务或查看进度不会执行，点「继续任务」才复核原申请并继续。受保护文件覆盖仍须单独确认。若重启时还有未交给 Pi 的读取结果，恢复记录只说明已读取、正文未保留，不重新读取，独立步骤可以继续。

重启后未决定的冲突仍留在原申请，不自动另存。批量中未受影响的文件先处理，已完成的写入和明确拒绝按调用编号保留，读取内容只保存在内存中。缺失回执不以同名对象存在为成功依据。用 `pnpm run test:subagent-runtime --permission-recovery` 验证实际文件、重启和批量接续，用 `node tests/chat/chat-sessions-electron.mjs --delivery-conflict` 核对界面，可附加 `--work-turn --cancel-delivery` 检查 Work 回复及取消。

受管 Pi 的文件申请由[权限库](../heart-portal/portal/src/permissions/store.rs)按真实操作生成可保存范围。「此任务内允许」只对原任务生效。单次新建只覆盖当前文件名。「始终允许」先在[审批框](../desktop/renderer/app/components/permissions.tsx)展示跨任务范围和撤销位置，主进程更换审批编号并保留原截止时间。逐项保存文件授权时，引擎在同一事务中保存答复和授权。离线工作授权由桌面端保存，写入失败时原申请仍待处理。关闭、稍后处理或拒绝不产生长期授权。

复用时核对主体、工作目录对象、模型路由和当前模型凭据的本地摘要、资源路径和对象标识以及操作。读取、列目录、搜索和追加各自独立。新建限定在工作目录内选定目录的直接子文件，不含子目录、读取、追加和覆盖。缺少稳定父目录、敏感读取、受保护写入和复制不提供长期选项。作用域不扩展到主聊天、命令或外部执行器。「本机权限 → 已保存的操作授权」从原任务保存的范围读取，按具体操作选择始终允许、不允许或每次询问。禁止的操作独立列出，解除前展示文件或上级目录规则是否会恢复允许。撤销只移除对应范围的选择，旧回复和相关尚未提交的许可随之失效。修改目录规则会清除其范围内的操作许可并保留明确禁止。成功执行才记录最近使用时间和任务，任务在当前对话可见时可打开原记录。用 `node tests/app/settings-navigation.mjs` 检查失败重试和返回路径，打包后运行 `node tests/app/electron-smoke.mjs --local-permissions` 检查工作目录权限选择及位置变更不写授权，并核对重新启动后的命令工具清单。用 `node tests/chat/approval-dialog-electron.mjs` 检查打包客户端的两步确认和返回操作。用 `node tests/portal/permissions-packaged.mjs` 核对真实聊天提交与本地 Relay 的关联、无来源拒绝和旧配置重启后的审批。

同一受管任务在同一轮并行提出的读取、列目录、搜索、新建和追加申请，可以在一张卡里审批。工具桥按执行信号归组，单次请求超出桥接数量或字节限制时走单项流程。引擎只展示还缺权限的操作，按审批消息大小分卡。复制和受保护文件覆盖单独处理。权限菜单把同一批待审项合并成一个入口。

统一选择「此任务内允许」或「拒绝」立即提交，全部可保存时才有统一的「始终允许」。切换「分别设置」保留未提交的选择，逐项选完才能提交。统一决定覆盖分项草稿。涉及长期授权时先核对每项范围、去重后的授权数和撤销入口。引擎按原申请编号和顺序核对整批决定，在同一事务中保存，权限按范围独立撤销。文件操作逐项执行，单项拒绝不阻止其他独立操作。重启后按工具调用编号匹配回执，按原始调用顺序交还模型。

内置 Pi 从原任务、会话文件和模型路由恢复。核对缺失的工具调用后，只补相应回执，再由原会话继续。读到的内容只在内存里传递给续跑流程。缺失回执、修改结果不明或原会话无法核对时停止自动接续。命令和外部执行器没有自动重放路径。可运行 `pnpm run test:subagent-runtime --permission-recovery`，用本机 Portal、Pi 和模拟 Relay、模型、审批端检查混合决定、重启、分项撤销、重复响应和取消。打包后运行 `node tests/chat/approval-dialog-electron.mjs`，在真实客户端检查窄窗、统一选择与分别设置、确认返回和关闭。

执行器连接中的「允许执行」按执行器分别保存。就绪状态、模型同步和安装状态不改变用户选择。关闭后禁止派发和续做，保留历史和停止操作。保存失败沿用原值。重新开启不会恢复旧审批或已失效的排队任务。

Work 中由 Being 发起的删除、处理阻塞、登记或创建项目目录等需要确认的操作逐次询问。旧版全局模式不能代替答复。拒绝、取消或切换 Being 后不提交该操作。

[会话移除](../desktop/main/chat/scene-commands.ts)只影响本机对话列表，历史消息保留。Being 须从主对话发起，主对话不能移除。审批期间释放修改队列，提交前校验连接、目标版本及是否将返回主对话。桌面按钮使用列表快照中的移除版本，改名后须重新确认。

[事项删除清单](../desktop/shared/work/deletion.ts)按本机记录列出删除、解除关联、移到未分配项目、子任务上移和前置任务缺失的影响。执行会话、交付记录和文件保留。桌面弹窗固定打开时的清单，用本地 `If-Match` 传递版本摘要。Being 命令由[删除处理](../desktop/main/work/routes/deletion.ts)逐次询问，普通工具许可不能代答。项目关联和事项写入按顺序复核清单，连接或来源失效、清单变化及执行中保护均阻止提交。检查可运行 `node tests/chat/client-context-electron.mjs --slow-review`、`node tests/chat/chat-sessions-electron.mjs` 和 `node tests/work/work-electron.mjs --work-deletion-review`。

桌面管理的内置文件工具由 Portal 解析实际路径。新建和复制使用排他创建，用户等待期间出现同名文件时停止。审批期间保留源对象和目标最近已存在目录的句柄，答复后重新核对。即使路径相同，目录或文件被替换也须停止。主对话和内置 Pi 共用文件分类和权限判定。普通文件整份覆盖与局部编辑都复用有效的目录读写授权。只读目录按需申请，禁止访问直接拒绝。仅新建或仅追加不包含覆盖权限。受保护配置和敏感文件仍单独核对。每次修改保留原文件标识、大小和修改时间，调用带有摘要时还需校验内容。追加时核对实际打开的文件，替换在发布临时文件前再检查一次。检查与重命名之间仍有并发窗口，不能据此保证外部原件的原子条件替换。该保护只适用于内置文件接口，不能替代命令和第三方工具的隔离。

Pi 任务经工具桥新建文件时，先持久化尝试，写入并同步后再记回执。同一任务不能用再次新建覆盖已成功的回执。重启遇到缺回执的尝试时标为中断，提示核查目标。重试在原生会话与无状态执行分流前统一拦截。外部执行器的本人审批由[适配器](../desktop/main/agent-bridge/codex.ts)按请求和执行轮次处理。同一条待处理请求重复到达时仅保留一个决定。新的请求不能沿用旧答复。[DeepSeek 适配器](../desktop/main/agent-bridge/deepseek.ts)在读取会话记录前就关联执行器开关，核对原轮次、工具调用编号、名称和参数后再询问。答复仅返回原连接。去重记录限于进程内的当前轮次或会话，尚未实现跨重启的外部审批回执核对。

桌面连接的 `portal_work` 和 `portal_client` 按具名能力送审和分派，解析失败时不能转入命令行。关闭命令执行时保留这些入口及现有进程的列表、轮询、日志和停止操作，禁用新命令和标准输入写入。操作仍须通过原有权限检查。

### 从编辑任务到验收

[方案解析器](../desktop/renderer/shared/components/work-plan.tsx)将目标和任务方案中省略的 `after`、`0` 或空数组统一视为无依赖。显式依赖只能引用排在当前步骤之前的任务。显示方案卡不会自动创建或派发任务。

在[任务小窗](../desktop/renderer/chat/components/work-task-preview.tsx)点“继续讨论”会把任务引用和补充内容追加到当前草稿，保留已有附件，等用户发送。开工前用 `task.ask` 提问时省略 `blocking`，收到答复后再调用 `run.start`。已有执行需要等待用户决定时，在原派发对话中使用 `blocking: true`，答复后通过原会话继续。`run.send` 复用原执行的对话。客户端用当前对话核对阻塞问题的答复，向 Pi 转发时去掉 `scene_id`。

桌面端按提交尝试保存待核实草稿。[聊天发件队列](../desktop/renderer/chat/runtime/outbox.ts)在发出请求前保存原文和会话，重启后不重发已开始提交的记录。回放已有事件和查询历史只读取状态。相同文本和相近时间不能作为服务回执。[Work 执行会话](../desktop/renderer/work/runtime/pending-runs.ts)按账号和连接范围保存原文、附件及原去向。恢复草稿只填写编辑器，重试前核对运行记录和重复风险。[Town](../desktop/main/town/ipc.ts)在确认后加密保存待核实内容，按连接主体和发件账号隔离。202 只表示受理，移除本机草稿不改变服务状态。丢回执和重启用 `node tests/work/delivery-recovery.mjs` 验证，Town 用 `node tests/town/town-sdk.mjs` 验证。

[交付归档](../desktop/main/work/deliveries.ts)支持逐行列出的工作区相对路径。[待你处理](../desktop/renderer/work/components/attention.tsx)按交付版本列出归档文件，执行说明可展开查看。纯文本交付直接展示正文。待审核页和任务小窗只从交付清单打开归档文件，避免从执行说明打开已被返工覆盖的源文件。通过成果接口取文件、比对版本、复制和验收前，按保存的长度与 SHA-256 核对归档内容。通知回执与任务验收分开记录。

“要求修改”在交付所属的执行会话里[起草返工意见](../desktop/renderer/work/models/rework-context.ts)。有退回的分项时带上核对依据，否则填写修改意见后才能发送。草稿优先列出交付文件的原路径。未归档时可从回执中提取本地路径，当前版本没有位置时还会查找同一执行会话已加载的历史交付。路径只提供线索，续聊沿用原工作目录和权限。

[执行回执](../desktop/main/work/execution.ts)中的 `done` 表示本轮执行结束。按返工草稿执行时，文件交付要提供本轮新增或内容有变化的文件链接。纯文本或工作区外的成果要附上内容或修改说明，并在末行写 `WORK_DELIVERED`。需要用户补充时末行写 `WORK_NEEDS_INPUT`。客户端也兼容旧回执中明确要求补充信息或声明未修改文件的中英文表述。等待补充的轮次只记执行历史，保留上一版交付和分项结论，暂停复核。用户在阻塞提示中提交答复后继续原会话。

[事项页面](../desktop/renderer/work/page.tsx)组合侧栏、任务和预览。[保存视图](../desktop/renderer/work/models/saved-views.ts)按 Being 隔离筛选条件和编辑草稿。[任务面板](../desktop/renderer/work/tasks/task-panel.tsx)负责列表、[编辑器](../desktop/renderer/work/tasks/task-editor.tsx)与[详情](../desktop/renderer/work/tasks/task-detail.tsx)之间的切换。详情组合[执行组](../desktop/renderer/work/tasks/task-execution.tsx)、[运行设置](../desktop/renderer/work/tasks/task-run-settings.tsx)、[复核](../desktop/renderer/work/tasks/task-review.tsx)和[交付验收](../desktop/renderer/work/tasks/task-delivery.tsx)。[检查点](../desktop/renderer/work/tasks/task-checkpoints.tsx)按任务匹配最近的执行轮次。

1. [自动执行面板](../desktop/renderer/work/projects/automation.tsx)从[事项模型](../desktop/renderer/work/models/work.ts)读取尚未提交的字段，其余值来自当前任务。单独保存前置关系时，保留未提交的指令和触发条件。
2. [事项路由](../desktop/main/work/routes/items.ts)处理请求。[执行规则](../desktop/main/work/runs/lifecycle.ts)检查当前前置交付和任务状态。[派发](../desktop/main/work/runs/dispatch.ts)和[自动执行](../desktop/main/work/runs/automation.ts)在真正启动时复查条件。等待期间前置任务被重开，队列中其他满足条件的任务仍能开工。
3. [共享规则](../desktop/shared/work/domain.ts)计算待验收和阻塞状态。预览只读，确认验收要对应用户看到的交付物和计划版本。旧轮次的审核结果不能关闭重开的任务。

[直接创建会话](../desktop/main/work/routes/sessions.ts)和事项派发调用同一套[启动逻辑](../desktop/main/work/runs/sessions.ts)。队列恢复时也直接调用执行层，避免在主进程内部重发页面请求。输入上限按 UTF-8 字节计算。[会话历史](../desktop/renderer/work/models/session-history.ts)按 Being 隔离缓存，切换后由事项模型决定是否提交异步结果。

[Subagent 配置](../desktop/main/subagent/profiles.ts)按 Being 保存已验证模型。设置页与任务选择器通过当前 Being 的 Loom 凭据请求 `GET /llm/{being_id}/v1/models`。内置执行器用 `self-hosted` 组和 `data[].id` 选择自部署模型。Portal 在单次执行时复用私有网关配置，将 ID 作为 `model` 传给 `POST /llm/{being_id}/v1/chat/completions`。旧任务保留原配置 ID，自定义模型仍须精确匹配配置和模型。设置页通过[模型转接](../desktop/main/subagent/network.ts)验证后写入本机私有配置。Work 和主对话方案只接收模型目录的公开字段。内置执行器的 `run.models` 返回配置组，`modelSelection` 中的 `provider` 是组 ID，`model` 是模型 ID。[派发校验](../desktop/main/work/model-selection.ts)在保存任务和启动执行时核对两者。Portal 在每次执行前解析配置，密钥只交给对应的 Pi 进程。默认或手选的已保存型号若未收录在 Pi 内置目录中，[Pi 执行器](https://github.com/d5z/heart-portal/blob/e5ba0011eaa330d457b54e8d214d9c51ae73375e/portal/src/subagent/pi_task.mjs)会在当前进程内按原 ID 注册。具名服务使用内置地址，忽略本机 `models.json` 的覆盖项。OpenAI 的目录外型号沿用设置页验证时的 Chat Completions 协议。只有 `portal-custom` 使用配置中的自定义地址。续聊或重试时省略选择沿用上一轮，传 `null` 恢复默认。运行 `node tests/work/work-electron.mjs --work-subagent-models` 检查切换和重派。

[聊天任务进度](../desktop/renderer/work/runtime/scene-progress.ts)先显示本地台账，仅使用本轮刷新返回的模型目录。切换 Being 或场景时取消旧查询。方案中指定的内置模型须经当前目录确认后才能保存或提交，也可改回默认模型。[默认模型健康检查](../desktop/main/portal/status.ts)排除本次验证前启动的任务，核对显式选型的提供方和模型 ID，再按结束时间选出最近结果。自部署模型兼容原配置 ID 和 `self-hosted` 分组。

[Home 设置](../desktop/main/app/settings.ts)按账号和 Being 端点保存独立的 Portal 配置。切换和退出后保留已验证的模型及其 ID。旧共享文件仅在已保存的 Home 连接能确认归属时迁移。私有配置损坏时先在同目录备份原始字节，再原子写入新配置。[插件模型](../desktop/main/plugins/dsh/subagent-model.ts)使用 Loom 网关前核对当前连接、授权和端点。仅中继授权不会复用旧网关凭据。

启动校验失败后，桌面端标记自动停用的执行器，下次启动时重试。首次启用或自动停用后成功更换默认模型时重启 Portal，启动失败则恢复之前的配置和运行状态。普通目录编辑无需重启。手动关闭和旧版无原因标记的关闭状态保留到用户明确启用。

模型验证票据绑定当前 Being 的完整端点，排队后在保存前复核。Network 保留上游状态、内容类型与正文，仅在提供方回显本次鉴权凭据时遮蔽该值。Google 自定义端点已有 `/v1`、`/v1alpha` 或 `/v1beta` 时，验证和 Pi 执行沿用该版本，其他地址默认使用 `/v1beta`。

规则变动先跑 [Work 测试](../tests/work/work-items.test.ts)。界面联动可在 `pnpm run build:chat` 后运行 `node tests/work/work-electron.mjs --work-task-goals`，跨插件验收用 `node tests/work/work-electron.mjs --work-plugin-journey`。

## English

The desktop shell and Web client share browser-safe Chat, Town and UI code. The arrows above represent source dependencies. Desktop pages access native capabilities through preload and trusted protocol requests. The main process owns authorization, credentials and writes. Web browser modules stay independent of the Node server and proxy.

Town follows the [Harness client package layout](https://github.com/deepseek-ai/deepseek-harness/tree/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client) within each process. [Chat session selection](../desktop/renderer/app/models/chat-sessions.ts) belongs to the shell. The shell mounts the [React conversation](../desktop/renderer/chat/desktop-conversation.tsx) directly. Each conversation has its own [host](../desktop/renderer/shared/services/chat-host.ts) and releases listeners on unmount. Each [SSE decoder](../desktop/renderer/chat/runtime/sse.ts) has its own `eventsource-parser`. Shared [Markdown components](../desktop/renderer/shared/components/markdown) use `marked` for token traversal. [Icons](../desktop/renderer/shared/icons/icon.tsx) use named `lucide-react` imports alongside custom glyphs.

The [plugin manager](../desktop/renderer/plugins/dsh/plugin-manager.tsx) handles pending changes while the [installer](../desktop/renderer/plugins/dsh/plugin-installer.tsx) owns the source input. Work owns [snapshot synchronization](../desktop/renderer/work/runtime/snapshot-sync.ts) and [session runs](../desktop/renderer/work/runtime/session-runs.ts) per Being. The [Portal service](../desktop/main/portal/background.ts) manages startup, shutdown and rollback. Registration records, status reads, history cleanup and Windows service commands live in separate modules.

On Windows, the [foreground supervisor](../desktop/main/portal/supervisor.ts) and [background script](../desktop/main/portal/runner.ts) remove the previous `.portal-ready.json` before each launch so polling cannot hold the old file open during replacement. The client checks both the PID and the launch nonce. The foreground startup check handles early exits. The supervisor schedules restarts after that check succeeds. Home retains a failed launch record for the current Being. A successful manual retry, a rollback that restores the previous engine, or signing out clears the corresponding record.

[Cloud data management](../desktop/renderer/home/components/cloud-data.tsx) uses Home's allowed actions and impact previews. Workspace deletion is permanent. Removing a recent entry only changes local history. The computer menu can reset cloud Chrome independently. The success notice disappears after 2.5 seconds. Scheduled cleanup remains visible until the computer reports a change. [Main](../desktop/main/home/privacy.ts) checks the active session, scopes and revision before submitting [allowed requests](../desktop/shared/home/privacy.ts). It saves the accepted task receipt per profile without retaining the password. Computer tasks use the operations endpoint, while file system tasks match the operation ID in the Home lifecycle. Run `node tests/home/privacy-electron.mjs` with the isolated Home fixture. Use only disposable accounts for live deletion tests.

[Desktop IPC contracts](../desktop/shared/host/ipc.ts) connect [main handlers](../desktop/main/app/ipc.ts) and [preload calls](../desktop/preload/ipc.ts). Requests reuse `DesktopAPI` signatures unless preload converts the payload, such as a file to a path. Main checks the sender, origin and business inputs. Preload exposes named methods and strips Electron events from [notifications](../desktop/main/app/events.ts). The caller owns the unsubscribe function. [Home routes](../desktop/shared/home/api.ts) define the method, path and accepted JSON fields for both the client and [request dispatch](../desktop/main/home/network.ts). DevTools shows the Home query, request body and original response. Preload translates conflicts for the UI. Desktop and Web share [scene directory validation](../desktop/shared/chat/scenes.ts) while each keeps its storage and legacy ID rules. Forge and the plugin host read the same [list of bundled plugins](../desktop/main/plugins/bundled.ts).

The [main process](../desktop/main/app/confirmation.ts) queues confirmations per window. The [shell](../desktop/renderer/app/components/desktop-confirmation.tsx) can answer only the current request ID. Closing a plugin session withdraws its own request. Hiding or reloading the main window and quitting the app release all pending confirmations, including those holding the installation queue. In-page actions reuse the [dialog](../desktop/renderer/shared/components/confirmation-dialog.tsx) and check the current account and session before writing.

Start at [bootstrap](../desktop/main/app/bootstrap.ts) to see which services handle [local protocol requests](../desktop/main/app/protocol.ts). For a model change, follow the [shared renderer service](../desktop/renderer/shared/services/being-model.ts) and [shared protocol](../desktop/shared/llm.ts) and verify the original method, response status and body in [Electron Network tests](../tests/app/being-model-network-electron.mjs). Keep credentials in the main process. [Web deployment](../web/README.md) uses a separate [server](../web/server.mjs) and [proxy](../web/proxy.mjs).

The main process owns [local Town credentials](../desktop/main/town/credentials.ts). Desktop and Web share the [Town client](../desktop/shared/town/client.ts). Each [chat session](../desktop/renderer/chat/hooks/use-chat-session.ts) creates the scene coordinator and supplies its stream factory. The session releases both the runtime and the bridge on unmount.

Desktop Town posts and replies require a one-time review of the sending account, destination, reply ID and complete message. The [main process](../desktop/main/town/ipc.ts) checks the connection and request again before posting. Direct messages require a Town ID. Drafting in chat leaves submission to the user. System mail selections only populate a local draft.

Shared contracts live under [chat](../desktop/shared/chat), [town](../desktop/shared/town), [work](../desktop/shared/work), [plugins](../desktop/shared/plugins), [home](../desktop/shared/home), [files](../desktop/shared/files) and [subagent](../desktop/shared/subagent). The [desktop API](../desktop/shared/types.ts) composes feature protocols and [host capabilities](../desktop/shared/host). Feature protocols stay independent of the assembled API and IPC map.

The [pairing dialog](../desktop/renderer/town/models/pairing.ts) releases its credentials before refreshing the page. Town and Connectors share the [installation state](../desktop/renderer/town/models/tool-library.ts). Switching identities invalidates pending reads and discards installation tickets. The [DSH protocol](../desktop/shared/plugins/dsh.ts) defines host messages and configuration snapshots. [Local services](../desktop/main/plugins/dsh/local-services.ts) validate external inputs before committing changes.

The renderer shares [activity views](../desktop/renderer/shared/components/chat-activity.tsx) and [attachment actions](../desktop/renderer/shared/components/attachment-download.tsx). The app shell composes [model settings](../desktop/renderer/app/components/model-settings.tsx). The [desktop](../desktop/renderer/app/styles.scss) and [Web](../web/styles.scss) style entries each load the shared styles they use. The [Web shell](../web/page.tsx) checks the sender, origin and current frame revision before acting on a message.

The cloud filter opens the existing app catalog. [Account access](../desktop/renderer/connectors/components/account-access.tsx) uses Home's installation-scoped Being permission only for a one-to-one account binding. Saving rechecks the binding, profile and revision. Pausing leaves the connection and individual tool preferences in place. Reconnecting does not restore permission. Automatic replies require an explicit action. The enabled action list includes Home defaults and is scoped to the selected connection. Home does not expose resource-specific standing grants here.

[Settings navigation](../desktop/renderer/app/components/settings.tsx) switches between sections. The [connector catalog](../desktop/renderer/connectors/hooks/use-connector-catalog.ts) and [tool toggles](../desktop/renderer/connectors/hooks/use-connector-tools.ts) share a [connector session](../desktop/renderer/connectors/runtime/connector-session.ts) that tracks pending authorizations across detail views.

[Composer drafts](../desktop/renderer/chat/runtime/composer-draft.ts) include attachments. The composer, pending attachments and send destination switch scenes together while history reads advance the shared cursor in order. Attachments and the outbox share an account scope. The [stream coordinator](../desktop/renderer/chat/runtime/stream.ts) owns [turn state](../desktop/renderer/chat/runtime/stream-turn.ts) per scene. After [submission](../desktop/renderer/chat/runtime/send.ts), only the current [SSE or replay reader](../desktop/renderer/chat/runtime/stream-reader.ts) can advance the cursor. A [pending reply](../desktop/renderer/chat/runtime/reply-wait.ts) can outlive the connection. The [stop action](../desktop/renderer/chat/runtime/stop.ts) cancels the current turn.

[ChatFlow](../desktop/renderer/chat/components/chat-flow.tsx) shares a history window between visible rows and the turn index. Restoring cached or fetched history preserves recorded events without adding a divider at the end of the page. The shell supplies callbacks for clipboard actions and opens the [standalone examples](../desktop/renderer/chat/ui-examples-main.tsx) at `beings://chat/ui-examples.html` on demand. Web loads `conversation.html` and supplies its own inline examples component. Only [isolated tests](../tests/support/standalone-chat.mjs) build the legacy chat document.

Short messages size to their content. [Intelligent UI and Work plans](../desktop/renderer/chat/styles/intelligent-ui/_artifact.scss) take their width from the message row, with actions wrapping when space runs out. Container queries prevent a form heading from sizing its parent bubble. When changing reply wrappers, check [streaming forms](../tests/intelligent-ui/intelligent-ui-chat.mjs), [proactive images and audio](../tests/attachments/chat-media-layout.mjs), [Work cards](../tests/chat/work-card-flow.mjs) and [Web history](../tests/web-styles.mjs).

Intelligent UI shows available content as it streams. A completed reply offers Add to draft unless it already has a visible follow-up action. Expanding a different interface or viewing its source keeps the current draft target. The composer [summarizes the selected snapshot](../desktop/renderer/chat/models/composer-ui-target.ts) with up to three visible values, prioritizing changes from the defaults. The summary is local. The full snapshot remains scoped to the conversation and revision. Removing the reference preserves the draft. Continuing from examples on desktop and Web also preserves existing text. Only an explicit send submits the message.

On first open, the desktop [storage migration](../desktop/renderer/chat/history/migrate.ts) reads the former `beings://chat` origin through a temporary hidden frame. It copies only missing records in batches, preserves account and scene scopes, and starts chat after the final commit. A retry keeps the original data intact. Run `node tests/chat/desktop-history-migration.mjs` against a packaged build to verify offline history and restart.

The [transcript](../desktop/renderer/chat/runtime/transcript.ts) applies live, replayed and restored messages. [Stream activity](../desktop/renderer/chat/runtime/stream-activity.ts) publishes reasoning and progress. The [scheduler](../desktop/renderer/chat/runtime/scheduler.ts) releases listeners and timers when the session ends. The chat component and the [background reader](../desktop/main/chat/client-context.ts) for `@context` and `@scenes` use the same [cache scope](../desktop/shared/chat/history.ts) to isolate linked accounts on a shared endpoint.

[History sync](../desktop/renderer/chat/history/sync.ts) fills holes at or below the cached cursor from the latest page on older servers. If the incremental request fails, the recovered rows and the cursor survive. A change in `history_epoch` retires completed streams and clears form selections and one-time edit requests across scenes. Live replies, queued messages and text drafts survive. Form and message block storage keys include the epoch when supplied.

Live replies, replay, history and search share the [Being reply rules](../desktop/renderer/chat/models/being-reply.ts). When a reply begins with a closed `<thinking>` block followed by an answer on a new line, the UI shows only the answer. User input and stored history stay intact.

The [composer queue](../desktop/renderer/chat/components/composer-queue.tsx) owns editing and focus. One [outbox](../desktop/renderer/chat/runtime/outbox.ts) per Being coordinates send order, attachment retries and cancellation across scenes. Its [store](../desktop/renderer/chat/runtime/queue.ts) persists unconfirmed messages. [Transport](../desktop/renderer/chat/runtime/transport.ts) prefetches history and the active stream. [Recovery](../desktop/renderer/chat/runtime/recovery.ts) classifies probes and replay events by scene. [History sync](../desktop/renderer/chat/history/sync.ts) manages pagination, cache and cursor ownership. [Local history](../desktop/renderer/chat/history/history-cache.ts) separates accounts and history epochs. With user confirmation, a legacy database contributes missing rows to a single account. Epoch changes restart sync from zero. Loading a search result leaves the sync cursor in place. [Reconciliation](../desktop/renderer/chat/history/reconcile.ts) matches local messages to persisted records.

For a tool result, follow [stream events](../desktop/renderer/chat/runtime/stream.ts) through [run activity](../desktop/renderer/chat/models/run-activity.ts) to [call matching](../desktop/renderer/chat/models/tool-activity.ts). Each scene has its own live log. Renderers consume snapshots. A reply can end while a tool result is still outstanding.

### Agent task environment

The [runtime lock](../scripts/portal-runtime/lock.json) pins Python 3.12.14, Node.js 24.22.3 and the Python wheels to the versions in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/scripts/primary-runtime/lock.json). On macOS, legacy service discovery and orphan recovery use the app’s Python in isolated mode. Windows builds include a [libuv patch](../scripts/portal-runtime/libuv-appcontainer.patch) for AppContainer pipes. The sandboxed [pnpm launcher](../scripts/portal-runtime/pnpm.cmd) tries native realpath first. If Windows denies the final path query, it checks each component inside the canonical Portal workspace and stops at links or inaccessible entries. Sandboxed pnpm keeps its store in the project’s `node_modules/.pnpm-store` so registration needs no directory link from a shared store. The Windows build patches the bundled pnpm shim writer to use the same path checks inside AppContainer. The [runtime installer](../desktop/main/portal/task-runtime.ts) checks the cached tools and distribution metadata before reuse and restores missing entries from the application.

Foreground and background Portal and workspace MCP servers use the bundled interpreters. The [startup environment](../desktop/main/platform/runtime-environment.ts) clears host overrides including `PYTHONHOME`, `PYTHONPATH`, `PYTHONEXECUTABLE`, `PYTHONPLATLIBDIR`, `NODE_OPTIONS` and `NODE_PATH`. Project virtual environments and local commands retain precedence in `portal_exec`. Chat advertises the runtime only while Portal is connected. Execution requires the configured permissions. The [Kit installer](../desktop/main/kits/install.ts) creates virtual environments with the bundled Python. Third-party dependencies may require a download.

On Unix, [Kit commands](../desktop/main/kits/runtime.ts) use a profile link to the bundled interpreters. Desktop refreshes the link on startup. Windows resolves commands through Portal’s search path. When the app moves, Desktop migrates commands with installation receipts that match the previous bundled interpreter, even while the old app exists. For Kit virtual environments built with that interpreter, it updates `pyvenv.cfg` and the interpreter link in place, preserving installed packages. Independent environments, other commands and imports without receipts stay unchanged. If a write fails, Desktop continues migrating the other Kits and retains the previous binary path in the local connection file for the next startup.

### Work and delivery review

Continue discussion in the [task preview](../desktop/renderer/chat/components/work-task-preview.tsx) adds the task reference and note to the current draft, keeps attachments and waits for the user to send it. Before dispatch, omit `blocking` from `task.ask` and wait for the answer before calling `run.start`. When an existing run must wait for a decision, set `blocking: true` in the conversation that started it and continue the same session after the user answers. The client checks the conversation for an answered blocker and removes `scene_id` before forwarding `run.send` to Pi.

Desktop keeps unresolved drafts per submission attempt. The [chat outbox](../desktop/renderer/chat/runtime/outbox.ts) saves text and conversation before posting. Restart never resubmits a send in progress. Replaying events and reading history are read-only. Similar text and timestamps cannot prove receipt. [Work sessions](../desktop/renderer/work/runtime/pending-runs.ts) keep text, attachments and destination in the account and connection scope. Restoring only fills the composer. Check run history and duplicate risk before retrying. [Town](../desktop/main/town/ipc.ts) encrypts pending posts after confirmation and isolates them by connection identity and sender. HTTP 202 means accepted. Removing a local draft leaves service status unchanged. Test recovery with `node tests/work/delivery-recovery.mjs` and Town with `node tests/town/town-sdk.mjs`.

[Delivery archival](../desktop/main/work/deliveries.ts) recognizes workspace-relative paths listed one per line. The [attention panel](../desktop/renderer/work/components/attention.tsx) lists files for the selected delivery version with expandable notes, or shows the full text for text-only deliveries. Both the panel and the task preview open archived files from the delivery list. Paths in the run summary can point to originals overwritten by a later revision. Result file lookup, comparison, copying and acceptance check archived bytes against the recorded size and SHA-256 digest. Notification receipts and task acceptance are separate.

Request changes opens a [draft](../desktop/renderer/work/models/rework-context.ts) in the worker session that produced the delivery. The user must enter feedback unless the draft already includes failed checks and their evidence. It lists original source paths when available. For unarchived work it looks for local paths in the receipt, then in earlier loaded deliveries from that session. These hints leave the working directory and access permissions unchanged.

A [run receipt](../desktop/main/work/execution.ts) with status `done` records a finished turn. When using a revision draft, link the new or changed files in the final reply. For text or changes outside the workspace, include the revised content or a description of the changes and end with `WORK_DELIVERED`. End requests for clarification with `WORK_NEEDS_INPUT`. Work also recognizes common English and Chinese requests for details and statements of no edits in older replies. A clarification stays in run history, preserves the previous delivery and its checks, and pauses review. Answering the blocker continues the same session.

[Saved task views](../desktop/renderer/work/models/saved-views.ts) isolate filters and drafts by Being. The [task panel](../desktop/renderer/work/tasks/task-panel.tsx) switches between the list, [editor](../desktop/renderer/work/tasks/task-editor.tsx) and [detail view](../desktop/renderer/work/tasks/task-detail.tsx). Details combine [execution groups](../desktop/renderer/work/tasks/task-execution.tsx), [run settings](../desktop/renderer/work/tasks/task-run-settings.tsx), [review](../desktop/renderer/work/tasks/task-review.tsx) and [deliveries](../desktop/renderer/work/tasks/task-delivery.tsx). [Checkpoints](../desktop/renderer/work/tasks/task-checkpoints.tsx) match each task to its latest execution.

For Work, the [model](../desktop/renderer/work/models/work.ts) keeps only edited draft fields. [Routes](../desktop/main/work/routes) handle HTTP and [queries](../desktop/main/work/queries) read persisted data. [Dispatch](../desktop/main/work/runs/dispatch.ts) rechecks prerequisites before a queued task can start. It calls the same [session launcher](../desktop/main/work/runs/sessions.ts) as direct creation. Prompt limits count UTF-8 bytes. [Session history](../desktop/renderer/work/models/session-history.ts) caches details per Being. An acceptance applies to a specific delivery and plan version. The [plugin SDK](../plugins/sdk/README.md) exposes the type contract, and the [plugin host](../desktop/main/plugins) enforces permissions. Run `node tests/work/work-electron.mjs --work-plugin-journey` to check that a stale acceptance is rejected and a dependent task starts once.

The [Subagent catalog](../desktop/main/subagent/profiles.ts) scopes verified models to a Being. The built-in executor lists live gateway IDs under `self-hosted` alongside saved custom models. Portal resolves the selected ID on the shared Being route for just that task. Older saved selections remain valid. The settings panel verifies a default or imported model through the [network relay](../desktop/main/subagent/network.ts) before saving it. For the built-in executor, `run.models` returns public groups. In `modelSelection`, `provider` is the saved group ID and `model` is the model ID. [Work](../desktop/main/work/model-selection.ts) checks both on save and dispatch. Portal resolves credentials for each Pi worker locally. For both default and explicit profiles, the [Pi worker](https://github.com/d5z/heart-portal/blob/e5ba0011eaa330d457b54e8d214d9c51ae73375e/portal/src/subagent/pi_task.mjs) registers a saved model missing from its bundled catalog under the exact ID for that process. Named providers use their built-in endpoints and ignore local `models.json` overrides. Unlisted OpenAI models use the same Chat Completions API as the settings probe. Only `portal-custom` takes an endpoint from the profile. Follow-ups and retries inherit the previous selection when omitted and use the current default for `null`.

[Chat progress](../desktop/renderer/work/runtime/scene-progress.ts) shows local tasks independently of the model catalog and uses only the catalog from the current refresh. Switching a Being or scene cancels pending requests. A plan with an explicit internal model requires a current match before saving or submitting. Users can switch back to the default. [Default model health](../desktop/main/portal/status.ts) excludes tasks started before validation, checks explicit selections against the provider and model ID, then uses the most recent completion. Gateway models accept both saved profile IDs and the `self-hosted` group.

[Home settings](../desktop/main/app/settings.ts) keep a separate Portal configuration for each account and Being endpoint. Switching or signing out preserves verified model IDs. A saved Home binding must identify the owner before Desktop migrates a shared file. Desktop backs up the original bytes of a corrupt private file before replacing it atomically. [Plugin model resolution](../desktop/main/plugins/dsh/subagent-model.ts) checks the current Loom authorization and endpoint before using the gateway. Relay-only connections cannot reuse a previous gateway credential.

Desktop marks executors disabled by startup verification failures for retry at the next start. First activation and a verified change of default after automatic disablement restart Portal. A failed start restores the previous configuration and runtime state. Ordinary catalog edits keep running tasks alive. Explicitly disabled executors and older disabled configurations without a recorded reason require manual activation.

## Localization

| Owner / 所属模块 | Dictionaries / 词典 |
| --- | --- |
| Desktop services / 主进程服务 | [main/locales](../desktop/main/locales) |
| Shell, Chat, Town and Work / 渲染层业务 | [renderer/locales](../desktop/renderer/locales) |
| Reusable controls and interactive views / 通用控件与智能交互 | [renderer/shared/locales](../desktop/renderer/shared/locales) |
| Cross-process contracts / 跨进程协议 | [shared/locales](../desktop/shared/locales) |
| Preload and Web / 预加载与网页版 | [preload/locales.ts](../desktop/preload/locales.ts), [web/locales.ts](../web/locales.ts) |

Desktop, Web and the DSH compatibility layer use the same [locale runtime](../desktop/shared/i18n/runtime.ts) with separate storage scopes. Desktop main commits a profile preference before publishing the versioned catalog to open windows and the plugin host. Web tabs and the chat frame read the latest saved choice on storage events. A missing pack leaves its preference intact. Restoring the pack activates it again. The two bundled languages are Simplified Chinese and English.

桌面主进程负责可选语言和偏好持久化。写入成功后，主进程更新菜单、托盘，并把带版本的语言列表、当前选择和扩展词典发给桌面壳、插件窗口、Home 查看器和常驻插件宿主。窗口加载完成时再同步一次，忽略过期版本。Web 按站点保存，聊天帧和其他标签页收到存储事件后重新读取最新值。两端都在原界面更新，保留会话、草稿和用户输入。

[DSH 兼容层](../plugins/DSH-COMPATIBILITY.md)默认跟随客户端，显式选择和插件自带的词典仅影响兼容层。Grove 通过已校验的帧会话同步语言。业务判断使用稳定标识，主题草稿和返工提示保留创建时的来源信息。历史消息、用户命名和外部服务返回的原文不随界面翻译。

### Language packs / 语言包

1. 随包语言由[语言列表](../desktop/shared/i18n/languages.ts)声明。界面选项、系统匹配、日期格式和词典类型都读取这份配置。功能词典在本地扩展 `LocaleNamespaceMap`，通过 [translator](../desktop/shared/i18n.ts) 绑定命名空间。每个随包语言都要覆盖全部键和具名占位符。
2. 扩展语言通过 `addLanguage` 声明语言标识、自称和已注册的回退语言，通过 `register` 为命名空间添加词典。桌面语言包在主进程注册，Web 在使用它的文档中注册。词典可先于语言加载，也可只提供部分翻译。卸载时分别调用二者返回的清理函数。
3. 新写入的偏好只能是 `system` 或已注册的语言。启动时遇到尚未加载的语言，或卸载当前语言时，暂按系统语言匹配并保留选择。语言重新注册后自动生效。缺词按本命名空间的回退链查到英文，再查 `common`，最后显示键名。
4. React 用 `useLocale()` 订阅快照，用 `localized` 按版本缓存文案和格式化器。添加或删除词典会更新快照和界面，只有实际语言改变才触发 DSH 的 `locale/change`。变更词典后运行[国际化检查](../tests/i18n.test.ts)，用[桌面回归](../tests/app/language-electron.mjs)和[网页回归](../tests/web-styles.mjs)验证切换和持久化。

## Checks / 验证

- `pnpm run check` checks types, localization, architecture, lint rules and formatting after `pnpm install --frozen-lockfile`. 插件 SDK 的公开声明单独执行严格类型检查，无需构建 Portal 或安装签名证书。
- [Architecture tests](../tests/architecture.test.ts) check local synchronous import cycles and layer boundaries. 类型依赖和异步加载不计入同步环。跨进程检查仍覆盖类型导入和动态导入。检查也覆盖跨功能私有样式和事项执行层对 HTTP 路由的反向调用。
- [Contributing](../CONTRIBUTING.md) lists targeted checks. [开发约定](../AGENTS.md)列出需要真实客户端验证的场景。
