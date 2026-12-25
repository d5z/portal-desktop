# Town Client architecture / 客户端架构

[简体中文](#简体中文) · [English](#english)

## 简体中文

Windows 主窗口由 Electron 的 Window Controls Overlay 提供系统按钮，桌面壳用 HTML 绘制可拖动的标题栏。布局按系统提供的标题栏可用区域避开按钮，全屏时收起标题栏。插件窗口保留原生边框。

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

桌面端已显示对话时，点击左侧「对话」图标会收起其他分栏，让当前对话铺满工作区，保留历史范围和输入草稿。事项视图有未保存的修改时，先询问是否保存。对话隐藏时，首次点击会在当前页面旁打开主对话。若内置浏览器占用了右栏，主对话会替换左侧页面，网页保持原状。再次点击会关闭浏览器。左上角头像仍用于返回主对话。

从事项分栏切回全宽对话时，[工作区](../desktop/renderer/app/styles/_workspace.scss)按最终宽度排版消息，输入框随可见区域展开。事项占满窗口时，[虚拟列表](../desktop/renderer/chat/components/messages.tsx)忽略隐藏时上报的零尺寸，保留当前挂载的消息和行高。对话重新显示时沿用原来的顶部留白和输入框高度。

Being 信息使用[原生模态框](../desktop/renderer/shared/components/dialog.tsx)在整个窗口居中。弹窗期间暂时隐藏浏览器的原生视图，关闭后恢复。运行 `pnpm run build:chat` 后用 `node tests/work/work-electron.mjs --workspace-chat` 验证分栏切换、草稿保留和弹窗。

[Being 语义色](../desktop/renderer/shared/styles/_dialogue-palette.scss)为浅色、深色、晨雾、夜海、霞光、鎏金提供相同的颜色角色。窗口和面板分别绘制底色，卡片使用实色，内嵌区域、悬停和按下分别叠加 3%、6% 和 10% 的黑色或白色。主按钮用 `--action-primary` 和 `--text-on-primary`，开关与滑块用 `--accent-default`。[主题标识](../desktop/shared/theme.ts)随外观消息同步至 Web 聊天帧和云电脑预览，导入的主题继续使用用户的颜色和字体。手动颜色和字体编辑器暂时隐藏。

桌面端在创建主窗口前读取本机外观设置。Windows 和 Linux 使用当前主题的面板底色绘制首帧，macOS 保留原生透明效果。加载页在本地主题返回后立即应用配色，应用快照和 Home 状态并行加载。

桌面端的[焦点样式](../desktop/renderer/shared/styles/interaction.scss)保持控件原有的边框和阴影。Tab 和 Shift+Tab 仍按原顺序移动焦点，聚焦消息后可用 Shift+F10 打开操作菜单。审批弹窗用文字下划线标明按 Enter 会执行的操作。系统强制颜色模式保留焦点提示。Web 聊天帧使用原有的键盘焦点样式。

默认的气泡布局按内容收窄短消息。桌面壳直接将布局偏好绑定到聊天容器和事项会话，选择后立即重排已显示的消息。Web 单独保存偏好，通过 `beings:reading` 的可选 `layout` 字段同步到聊天帧。切换到[对话流](../desktop/renderer/chat/styles/_flow-layout.scss)时，回复使用消息区的可用宽度，输入框保持原宽。主动推送由外层气泡统一承载正文，段落中的文件卡片保留上下间距。任务文档和成果预览保留原排版。运行 `pnpm run build:chat` 后用 `node tests/work/work-electron.mjs --message-layout` 验证布局切换和重载恢复。

桌面聊天的 `.chat-root` 和 `#app` 逐层继承 `#chat-frame` 的圆角，让顶部和底部的渐变模糊在侧栏开合时贴合面板。点击消息里的链接或文件时，[阅读位置控制](../desktop/renderer/chat/hooks/use-message-scroll.ts)在侧栏开合期间保留点击处的纵向位置。侧栏测量时，浏览器可能临时缩短滚动范围，这次位移不算手动滚动。用户主动滚动对话后改为保留新的阅读位置。运行 `node tests/app/workspace-motion.mjs` 检查动画中的圆角、模糊效果和窄窗预览前后的阅读位置。

[智能 UI 和工作方案](../desktop/renderer/chat/styles/intelligent-ui/_artifact.scss)从消息行获得可用宽度，操作区空间不足时换行。智能 UI 使用容器查询，不能靠标题撑开外层气泡。改动消息包装时，分别检查[生成中的表单](../tests/intelligent-ui/intelligent-ui-chat.mjs)、[主动推送和音频](../tests/attachments/chat-media-layout.mjs)、[工作卡片](../tests/chat/work-card-flow.mjs)及 [Web 历史回放](../tests/web-styles.mjs)。

智能 UI 生成时先展示可用内容，完成后再显示“带入草稿”。有可见的专用继续按钮时，保留该按钮。展开和查看源码不切换引用对象。输入框从[当前界面快照](../desktop/renderer/chat/models/composer-ui-target.ts)选取最多三项可见值，优先展示与默认值不同的内容。组件树留在本地。发送时只引用所选界面的标识、版本、标题和当前取值。取消引用保留草稿，用户确认发送后才提交。桌面与 Web 从交互示例返回时都保留已有草稿。

首次打开桌面对话时，[迁移器](../desktop/renderer/chat/history/migrate.ts)通过临时隐藏帧读取旧 `beings://chat` 存储，按原账号和会话范围分批复制到桌面源。只补缺失记录，所有事务完成后再标记成功并启动聊天。失败可重试，旧数据保留。打包后运行 `node tests/chat/desktop-history-migration.mjs` 验证离线升级和重启。

[历史缓存](../desktop/renderer/chat/history/history-cache.ts)保留 Home 和已关联 Loom 账号的完整范围。开发环境的 `home:dev:`、`loom:dev:` 与正式环境的 `home:`、`loom:` 分别保存消息、同步游标、图片预览和历史版本。开发环境不会自动读取同名的正式库。旧版未标记环境的账号库需单独核实来源、账号、Being 和历史版本后再恢复，只补缺失记录，保留目标游标。向上翻页遇到多个序号缺口时，如果从本地页最早一条之后查到的首条远端记录已越过整页，就直接显示该页。正向补读只在本次扫描内跳过已核对的空区间。运行 `node tests/chat/history-cache.mjs` 验证隔离、重开和补读。

旧聊天导入只在同一历史版本的旧库中存在当前账号库缺少的 `seq` 时提示。确认归属后按写入时的实际数据去重，显示新增和跳过的数量。等待期间同步已补齐时提示无需导入。

参考 DeepSeek Harness 的[客户端目录](https://github.com/deepseek-ai/deepseek-harness/tree/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client)和[状态归属规则](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/AGENTS.md)，Town 在现有进程目录内按功能组织代码。页面组合各部分，局部交互跟随组件，共享状态跟随所属实例。拆分时先确认谁负责创建、更新和释放资源。

| Harness 目录 | Town 对应模块 | 职责 |
| --- | --- | --- |
| `ui-conversation` | [聊天页](../desktop/renderer/chat/page.tsx) · [会话切换](../desktop/renderer/app/models/chat-sessions.ts) · [宿主桥接](../desktop/renderer/chat/hooks/use-chat-bridge.ts) | 桌面壳管理会话选择和历史定位，桌面聊天组件按会话绑定和释放监听。 |
| `ui-primitives` | [Markdown](../desktop/renderer/shared/components/markdown) · [图标](../desktop/renderer/shared/icons/icon.tsx) | 消息和预览复用渲染逻辑。用 `marked` 遍历嵌套链接，用 `lucide-react` 提供通用图标，定制路径按用途存放。 |
| `ui-plugin-manager` | [管理页](../desktop/renderer/plugins/dsh/plugin-manager.tsx) · [详情](../desktop/renderer/plugins/dsh/plugin-detail.tsx) · [安装](../desktop/renderer/plugins/dsh/plugin-installer.tsx) | 管理页协调操作和离开确认，安装弹窗管理来源输入，详情页展示插件能力与配置。 |
| `ui-goal`、`ui-plan` | [目标](../desktop/renderer/work/goals) · [快照同步](../desktop/renderer/work/runtime/snapshot-sync.ts) · [执行会话](../desktop/renderer/work/runtime/session-runs.ts) | 视图持有局部选择，事项实例按 Being 管理快照、执行与草稿，旧请求不能覆盖当前选择。 |

[聊天历史窗口](../desktop/renderer/chat/hooks/use-history-window.ts)参考 [DeepSeek Harness 的滚动控制](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/ui-chat/src/client/chat/use-chat-scroll.ts)，将读取历史与挂载消息分开。启动时沿用最近历史条数设置。跟随底部时，时间线从最近 40 个条目开始；早于已加载最早 Heart 序号的无序号网关补充附件暂不提前展示，直到向前翻页到达对应历史起点或历史已读完，避免旧补充音频悬在最新对话上方并阻断继续上翻。翻页沿用 [Orca 的顶部标记](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/renderer/src/components/native-chat/viewport/history/use-native-chat-older-history-autoload.ts)。向上滚动即停止跟随，即使只移动了 1 像素。手动向下滚到距底部 2 像素以内或点击回到底部时恢复跟随。历史翻页的高度补偿不计入手势位移。离开底部后，跟随状态立即同步到历史窗口，`IntersectionObserver` 在距顶部 5000 像素内预取 40 项，首条消息或最早历史序号变化时重新观察。展开已归档的内存缓存页前先从 IndexedDB 预水合正文与关联工具记录，避免先渲染占位骨架再跳高。预取只扩展历史，不扩大挂载范围。[历史分页](../desktop/renderer/chat/history/pagination.ts)按 IndexedDB 游标顺序检查全局序号，再筛选场景。缓存命中但中间有缺口时，先显示相邻记录，按 `after` 和 `limit` 分页补齐缺口。向前查找更早的消息时，遇到整段空序号会扩大查找范围。向后补读时按服务器返回的序号推进，到达缺口另一侧就停止。补读保留正向同步游标。切换会话或点击回到底部会取消正在进行的历史补取。

[消息列表](../desktop/renderer/chat/components/messages.tsx)使用 [TanStack Virtual](https://tanstack.com/virtual/latest/docs/api/virtualizer) 按消息 ID [保留小数像素行高](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/renderer/src/components/native-chat/viewport/virtualization/use-native-chat-kept-row-sizes.ts)，首次非空渲染在跟随底部时直接挂载尾部候选行并在绘制前对齐底边，上下各预渲染最多 5 行。每侧在一个视口高度内按实测行高取舍，保留紧邻的一行。参考 DeepSeek Harness 的[稳定列表键](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/client/ui-chat/src/client/chat/ChatFlow.tsx#L52-L60)和[按消息订阅](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/client/ui-chat/src/client/chat/ChatNodeSeat.tsx#L51-L58)，首次对齐底部后释放临时测量行。用户开始翻阅历史后，短距离折返时按消息 ID 复用已挂载的相邻行。每侧最多向外保留到第 18 行，含可见区共用 40 行预算，可见内容优先。遇到未挂载的行即停止扩展，正文预取范围仍按可见区与新预渲染行计算。流式增量帧复用已完成工具轮次、历史派生和提问索引，只重绘正在生成的行。[消息间距](../desktop/renderer/chat/styles/desktop-messages/_viewport.scss)计入前一行的下边距，向上滚动时挂载上一条消息不会改变原首行的高度，避免缓冲区反复增减。在列表前方插入或移除消息时，虚拟列表会在渲染期间更新可见范围和滚动位置。同一批消息在 React 严格模式下重复渲染时，共用翻页前的滚动位置，提交时只补偿一次高度变化，保留同一帧的滚动输入。图片加载和换行由[阅读位置控制](../desktop/renderer/chat/hooks/use-message-scroll.ts)保持可见段落，并将音频与附件卡片视为整体锚点，忽略隐藏媒体节点；对话流内的单图、多图宫格、生图卡片、文件卡片、音频卡片与交付文件均采用固定尺寸容器（图片缩略瓦片点击放大预览，近期缩略图与生图快照有界驻留内存），从骨架、冷加载到虚拟列表卸载重挂全程保持高度恒定。恢复长回复时，如果估算范围与阅读位置相隔一页以上，先检查原消息是否仍在屏幕内。仍可见时围绕它挂载相邻行，避免一次渲染中间所有消息，挤掉正在阅读的正文。拖动滚动条使原消息离开屏幕后，按新范围挂载。工作计划或提交记录切换视图前，先按当前滚动位置记录可见段落，避免卡片收起后跳回更早的消息。切换布局后重新测量挂载行，清除屏外旧行高。更早历史的平铺加载提示随对话流置于顶部边界，后台预取不弹出浮动状态条，快速缓存读取时不显示。提问索引也使用固定行高的虚拟列表，只解析可见问题和上下各 4 条缓冲内的 Markdown 标题。提问索引和搜索先定位虚拟行，挂载后再对齐气泡。运行 `node tests/chat/chat-history-window.mjs` 验证开发版和生产版的双向翻页滚动、停滚后的位置稳定性、自动加载、多比例图片滚回稳定性、前置补充音频翻页以及切换气泡和对话流布局时的阅读位置，运行 `node tests/chat/chat-render-performance.mjs` 验证流式更新。

[视口钩子](../desktop/renderer/chat/hooks/use-transcript-memory.ts)上报可见消息 ID 和跟随状态。[会话实例](../desktop/renderer/chat/history/transcript-memory.ts)管理翻页、正文和工具记录恢复、缓存提交订阅与内存清理。[场景协调器](../desktop/renderer/chat/runtime/scenes.ts)按选中房间的设置过滤共享回复。相邻窗口复用在途读取。插入前复核场景、显示范围、历史版本和首条消息。搜索改变翻页起点后，丢弃旧结果。参考 [Orca 的历史分页](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/renderer/src/components/native-chat/viewport/history/native-chat-pagination.ts)和 [DeepSeek Harness 的会话控制器](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/api/session-controller/src/client/sessions/session.ts)。

正文缓存保留时间线最近 40 项。预取窗口只按消息计数，用范围内首条消息的 ID 判断滚动方向，避免翻页或工具记录的恢复和移除引发反复加载。跟随底部时在预渲染范围上下各预取 12 至 19 条消息。阅读历史时，窗口最多保留 60 条消息，在滚动方向前方预取约 32 条，后方保留至少 18 条，方便快速折返。预取边界每 8 条消息移动一次，合并回复包含的原始消息一起加载。正文读回与移出合并成一次更新。只有 IndexedDB 已提交的正文才能移出内存。场景加载期间暂停清理，等本地缓存与远端记录合并，再按当前场景的可见窗口取舍。[历史索引](../desktop/renderer/chat/history/transcript-window.ts)在跟随底部时保留最近两页（80 项），提问预览最多保留 240 个字符。阅读历史时保留起始页、最新两页及预取范围两侧各 64 项，移出窗口时一并释放消息序号和旧行高。接近已释放的区间时，按方向合并附近的序号缺口，从 IndexedDB 每个方向补读最多 40 项，跳过其他会话和已在内存中的记录。滑动换向时复用同一会话中仍在读取的消息。缓存最多保留 160 条跳过记录的会话 ID 和角色，避免反复扫描同一段。切换历史版本后丢弃过期结果。发送中、等待重试及尚未可靠写入的消息保留原文。搜索逐页扫描，最多保留 200 条命中摘要，跳转时再取正文和上下文。

[流式回复](../desktop/renderer/chat/models/being-reply.ts)保留原提问 ID。缺少保存回执时，客户端只检查同一会话中序号紧接原提问的历史回答。若它的开头与已收到的整段文字一致，就用它补全这条回复。流仍在输出时只显示原气泡，流结束或断线后由[历史合并](../desktop/renderer/chat/history/reconcile.ts)在原气泡上补全正文并关联历史序号。主动推送、工具进度和已有独立序号的消息各自保留。用 `pnpm test tests/chat/chat-activity-recovery.test.ts` 验证历史先到、后到和断线回放。

[工具活动](../desktop/renderer/chat/models/tool-activity.ts)复制截短的摘要和详情，避免字符串切片引用整份输出。时间线末尾 6 项以外的已完成运行把参数、结果和思考详情写到[临时数据库](../desktop/renderer/chat/history/activity-details.ts)。已绑定历史序号的工具摘要与单步详情分开加密，使用同一事务写入。消息离开正文窗口时释放已写入的摘要及读取函数，滚回时按消息序号恢复摘要，并将其关联到当前气泡。密钥只留在当前渲染实例中，关闭实例时释放数据库连接并删除临时库。写入失败则保留内存原文。展开单步时读取该步，收起或卸载时释放。复制 JSON 只读取所选轮次的详情。

[Markdown 输入框](../desktop/renderer/shared/components/markdown-editor.tsx)区分用户主动删除和外部清空草稿。后者重置 ProseMirror 的编辑历史，并把可编辑根节点短暂移出后放回原位，释放 Chromium 原生撤销记录对旧文本和换行元素的引用。沿用编辑器实例并恢复原有焦点。当前草稿中的删除仍可撤销。

运行 `node tests/chat/chat-payload-memory.mjs` 验证索引释放、双向回读、工具摘要恢复、单步展开和写入失败恢复。

[流解码](../desktop/renderer/chat/runtime/sse.ts)为每个响应创建独立的 `eventsource-parser`，处理跨分块的 UTF-8 与换行符。[读取器](../desktop/renderer/chat/runtime/stream-reader.ts)负责游标和重放。主进程的 [Portal 后台服务](../desktop/main/portal/background.ts)管理启停与回滚，[注册记录](../desktop/main/portal/service-record.ts)、[状态读取](../desktop/main/portal/service-status.ts)、[历史清理](../desktop/main/portal/service-history.ts)和 [Windows 服务命令](../desktop/main/portal/windows-service.ts)各自独立。

Windows 的[前台进程管理器](../desktop/main/portal/supervisor.ts)和[后台脚本](../desktop/main/portal/runner.ts)在每次启动引擎前清除上一次的 `.portal-ready.json`。这样，轮询不会打开即将被替换的旧文件。客户端只接受 PID 和本次启动随机值都匹配的就绪记录。启动检查期间退出由当前启动流程处理，已经运行的引擎退出后才由守护程序安排重启。Home 自动启动失败后保留当前 Being 的失败记录，用户可在 Portal 设置中手动重试。手动重试成功、回滚恢复原引擎成功或退出登录时，清除对应的启动失败记录。

### 跨端改动放在哪里

- **桌面 IPC**　[请求和事件](../desktop/shared/host/ipc.ts)约束[主进程注册](../desktop/main/app/ipc.ts)与 [preload 调用](../desktop/preload/ipc.ts)。普通请求复用 `DesktopAPI` 的参数和返回值，文件路径等转换单独声明。主进程核对发送窗口、来源和业务输入。[通知](../desktop/main/app/events.ts)只向页面暴露具名订阅，preload 剥离 Electron 事件。主进程跳过已销毁的页面和已脱离的主帧，重新加载后向新主帧发送通知。启动终端断开时，[标准输出和错误输出](../desktop/main/app/console-output.ts)的写入错误 `EIO` 和 `EPIPE` 每条流只记录一次。注册订阅的组件负责调用返回的取消函数。见[窗口隔离和清理测试](../tests/app/desktop-events.test.ts)。
- **主窗口**　macOS 主窗口通过[原生窗口模块](../desktop/main/app/macos-window.m)在导航栏内居中排列系统按钮，保留原生点击范围。调整窗口大小或退出全屏时重新应用间距。[主进程](../desktop/main/app/window.ts)在进入全屏、退出全屏和页面加载完成时同步原生窗口状态。[桌面壳](../desktop/renderer/main.tsx)根据该状态切换 `html[data-fullscreen]`。全屏时工作区外框使用直角和不透明背景，去掉描边，内部面板保留各自的圆角。见[窗口生命周期测试](../tests/app/client-lifecycle.mjs)。
- **操作确认**　[主进程确认队列](../desktop/main/app/confirmation.ts)按窗口管理请求。[桌面壳](../desktop/renderer/app/components/desktop-confirmation.tsx)只展示队首，回答须匹配当前请求 ID。关闭插件会话只撤销它的请求。隐藏主窗口、重载或退出时取消队列，释放等待中的安装事务。页面内的确认复用[对话框](../desktop/renderer/shared/components/confirmation-dialog.tsx)，提交前核对当前账号和会话。见[队列测试](../tests/app/desktop-boundaries.test.ts)和[实机退出测试](../tests/app/client-lifecycle.mjs)。
- **消息浮层**　Web 与 Desktop 共用[消息浮层定位](../desktop/renderer/shared/lib/message-overlay.ts)。消息操作提示、排队消息提示和右键菜单按实际尺寸选择留白，空间不足时优先避开指针、选区和操作按钮。
- **DEV 问题反馈**　桌面主菜单和消息菜单通过弹窗展示[反馈表单](../desktop/renderer/home/components/feedback-dialog.tsx)。消息菜单预填选中文字或当前消息的前 2,000 个字符。主对话中通过加号或斜杠菜单选择「问题反馈」，只在输入框插入 `/feed` 命令标签，保留已写的描述。发送后和重新加载历史时，消息气泡显示相同的图标、标签和用户补充的说明。已登录时，客户端将 `/feed` 和可选补充说明作为普通主对话请求发送给 Being，沿用消息排队和历史记录。编辑排队消息时删除 `/feed` 会同时移除反馈指令。对话内表单打开期间，其他反馈入口不会覆盖当前草稿。未填说明时，命令会带上「请将最近讨论的客户端问题直接整理成反馈正文，无需追问。」Being 根据当前对话起草正文。[反馈卡片协议](../desktop/shared/chat/feedback.ts)要求 Being 返回单个 JSON 对象 `{"type":"being.feedback","version":1,"category":"bug","description":"反馈正文"}`。分类只接受 `bug`、`feature_request` 或 `other`，没有依据时允许空描述。客户端通过 `scene_meta.guide` 约定格式。为兼容未采用该说明的 Heart，发送前还在 `/feed` 命令末尾附上固定的返回格式，本地气泡、队列和历史不展示该后缀。仅当本次请求在当前主对话收到完整且通过校验的 JSON 回复后，客户端才在对应 Being 消息处自动展开表单，并预填描述和分类。选择、排队、流式生成、普通文本或无效 JSON 均不自动打开表单、不截图、不查询邮箱。生成、编辑和提交状态复用同一个 Being 消息气泡。编辑区随对话滚动，描述按内容增高，窄窗内控件自动换行，不另开弹窗。起草请求不附带表单邮箱、截图、图片、日志或聊天输入框中的待发附件。关闭表单或在另一台 DEV 客户端加载主对话时，根据同一场景的结构化回复还原反馈草稿卡片，旧版纯文本需要有对应的命令。点击「编辑反馈」直接展开行内表单，不再向 Being 发送消息。未提交的历史卡片只还原原始草稿，不同步本地修改或附件。单纯浏览不会触发截图或邮箱查询。已登录时，首次截图先隐藏表单和菜单，对话内重拍时隐藏本地填写的内容和图片，再由[主进程](../desktop/main/app/diagnostics.ts)截取 Being 主窗口可见内容，默认附上 PNG。截图仅在内存中预览，可放大、重拍或移除。可另选最多 5 张补充图片，窗口截图和日志不占用这 5 个名额。截图失败仍可填写和添加图片。打开表单时通过 `GET /v1/me/recovery-email` 预填已验证的邮箱，用户可修改。未绑定或查询失败时手动填写，迟到的响应不会覆盖用户已编辑或清空的内容。联系邮箱必填，修改只作用于本次反馈。用户确认邮箱和描述并点击提交后，[提交服务](../desktop/renderer/home/services/feedback.ts)才预留和上传选中的图片、脱敏日志。勾选日志后，提交时通过本地受鉴权的 `GET beings://desktop/feedback/log-archive` 复用「收集日志」的快照和脱敏 ZIP 打包流程，包含客户端、Portal、轮转日志和安装日志。归档以 `Being-logs.zip`（`kind=log`，`application/zip`）上传。临时包在流关闭时清除，不写入下载目录。收集失败保留表单，允许重试或取消勾选。[主进程](../desktop/main/home/feedback.ts)保管对象存储签名，切换 Home 会话时撤销上传授权。表单内重试复用已成功分片。对话卡片等到取得历史消息序号后可提交。按 Home 账号、Being（缺失时用历史缓存范围）、历史版本、场景和回复序号生成[卡片标识](../desktop/renderer/shared/services/feedback-status.ts)，其摘要作为提交的 `Idempotency-Key`，修改内容和重新打开同一卡片不换键。Home 创建成功或幂等重放，或提交接口明确返回 `409 idempotency_conflict` 时，本机仅记录已提交标记，气泡显示「反馈已提交」，不再提供编辑或提交入口。上传冲突及其他错误保留表单。客户端不显示或请求回执。Home 只支持按 `feedback_id` 查详情，无法按消息查询。换设备或清除标记后，使用相同键提交才会获知已有反馈。旧版随机键无法追溯。仅启用 DEV Home 的桌面构建开放[反馈路由](../desktop/shared/home/feedback.ts)。
- **等待动画**　Web 和 Desktop 共用[思考状态组件](../desktop/renderer/shared/components/chat-activity.tsx)与[右栏头像](../desktop/renderer/app/components/being-orb.tsx)。开启思考链路时，运行中的摘要行在计时文字左侧显示蝴蝶。关闭思考链路时，等待气泡使用同一套 SVG，首段正文出现时移除气泡。头像使用透明版交付组件内的交互 SVG，待命时跟随鼠标，思考和执行时循环，任务结束后原地收尾。头像的悬停区以图标为中心，宽高各为图标的 1.2 倍。系统开启减少动态效果时，两处都显示静态标志。
- **Being 显示名**　桌面和 Web 共用[名称与头像规则](../desktop/renderer/shared/lib/being-name.ts)。优先显示 Heart 的 `being_name`，包括 `Being`。仅通过 Home 连接且无法获取 Heart 名称时使用 `/v1/me` 中的 `being.display_name`。直连时依次取 `/api/status` 提供的名称、Town 昵称、已核对归属的 Home 名称。没有有效名称时显示 Being ID。Web 在同一账号下刷新名称时保留聊天帧，场景和历史记录沿用原标识。
- **Home 访问与云电脑刷新**　[账号刷新](../desktop/main/home/service.ts)在登录、窗口聚焦和恢复联网时核对账号、使用资格与 Heart 绑定，不请求云电脑、云浏览器或操作进度。短暂断网、超时、限流或服务异常时，只保留同一会话已验证的访问状态。桌面端和 Web 在账号后台同步首次失败时静默重试，连续第二次失败显示灰色提示，从首次失败起满 60 秒显示黄色提醒，恢复后自动消失。窗口处于前台且在线时，[自动重试](../desktop/renderer/shared/components/home-access.tsx)从 5 秒逐步延长至 60 秒。首次校验失败不开放聊天，确认资格暂停、身份变化或登录过期时收回原会话访问权限。电脑面板和云数据管理通过 `refreshComputer()` 按需读取资源，查询异常不会覆盖账号状态。写操作和签发查看票据前重新校验权限。
- **Home 云端数据管理**　[资料页](../desktop/renderer/home/components/cloud-data.tsx)按当前 Home 的 `lifecycle.allowed_actions` 和影响预览展示注销与重开。[Web](../web/cloud-data.ts) 复用该界面，使用部署环境的 Home 会话，提交前重新核对账号、Being 档案和预览版本。浏览器按站点、账号和档案在当前标签页保存任务回执。桌面端资料库的工作区菜单可以永久删除文件或目录，最近记录中的移除只影响本机历史。电脑菜单可清除云端 Chrome 资料。清理成功提示在 2.5 秒后消失，预约清理状态跟随云电脑状态更新。[写请求](../desktop/renderer/home/services/privacy.ts)按[方法表](../desktop/shared/home/privacy.ts)走 `beings://desktop/v1/me/…`。[主进程](../desktop/main/home/privacy.ts)检查会话、权限、字段和预览版本。202 受理后仅保存按 Home 档案隔离的任务回执，密码不进入持久化队列。本机写入失败时仍转发原始 202、Location 和正文。当前会话保留回执并显示警告，刷新只重试保存当前回执，新回执接管后停止重试旧记录。[HomeService](../desktop/main/home/service.ts)通过电脑任务接口跟踪电脑注销和重开，文件系统任务按 `lifecycle.operation.id` 匹配。浏览器清理完成且就绪后才可接管。用 `node tests/home/privacy-electron.mjs` 验证隔离的模拟 Home 服务，真实清理联调只用可销毁的专用测试账号。
- **首次启动云电脑**　桌面和 Web 根据 `GET /v1/me` 区分尚未创建（`unprovisioned`）和已注销（`closed`）。前者在账号与 Being 匹配、`computer_enabled` 为真、文件系统为 `enabled` 且存储为 `ready` 时显示「创建并启动」。只有用户点击才发送带幂等键的 `POST /v1/me/computer/ensure`。刷新时先看 Home 的生命周期，实例创建后再读取电脑及浏览器状态。已注销的资源仍需按云端数据管理流程重开。
- **Home 连接器**　[协议表](../desktop/shared/home/api.ts)声明 HTTP 方法、资源路径和允许的 JSON 字段。preload 直接构造 Home 的查询参数和请求正文。[主进程](../desktop/main/home/network.ts)处理预检和访问控制，[连接器](../desktop/main/home/connectors.ts)校验业务字段并通过 HomeClient 发出请求。Network 保留上游状态、内容类型和错误正文，界面单独处理冲突提示。打开授权页和领取本机访问凭据仍用 IPC。
- **飞书机器人（Desktop 和 Web）**　[应用目录](../desktop/renderer/connectors/models/catalog.ts)分别展示飞书机器人和飞书个人连接。个人连接走原有 Kit 流程，机器人的状态和权限独立于个人安装记录。两端共用[机器人协议](../desktop/shared/home/feishu.ts)和[详情页](../desktop/renderer/connectors/components/feishu-detail.tsx)。Desktop 通过 `beings://desktop/v1/me/feishu-bot` 访问 Home，[Web](../web/feishu.ts) 通过当前环境的 Home 会话请求 `/v1/me/feishu-bot`，写入前重新核对账号和 Being。创建应用时，Desktop 暂时收起设置并在内置浏览器打开经校验的飞书地址，Web 在点击时预开新标签页。服务端负责自动绑定，客户端在等待审批时调用 `poll`，连接启动后改为读取状态。服务端返回 `expired`、`check_app`，或等待满五分钟后仍返回 `pending` 时提供手动接入。停用和恢复保留绑定，断开使用 `unlink`。工具列表和开关复用 Kit 安装与版本校验，仅展示当前通道的 `feishu_app_bot.*` 工具。私聊验证必须匹配当前应用和本次回执。群聊发起人及跨群数据权限由网关执行。
- **会话恢复**　桌面和 Web 复用[目录校验](../desktop/shared/chat/scenes.ts)，检查名称、重复 ID 和当前会话归属。[桌面](../desktop/main/chat/scene.ts)与 [Web](../web/scenes.ts)各自管理存储、旧版 ID 格式及恢复策略。读取失败时保留原数据。
- **随包插件**　[打包清单](../desktop/main/plugins/bundled.ts)由 Forge 和插件宿主共用。安装请求只能按清单 ID 选择受信目录，宿主读取包后核对 manifest，再请求用户确认。见[多插件与身份错配测试](../tests/plugins/bundled-plugins.test.ts)。
- **Town 状态**　[配对模型](../desktop/renderer/town/models/pairing.ts)管理一次弹窗的凭据和取消操作。配对成功先退出忙碌状态，再刷新列表。[工具库](../desktop/renderer/town/models/tool-library.ts)持有本机清单、安装票据和删除确认。Town 和连接器共用安装进度，切换账号时释放旧票据，旧请求不能写入当前清单。
- **DSH 插件**　[宿主协议](../desktop/shared/plugins/dsh.ts)定义进程消息和配置快照。[本地服务](../desktop/main/plugins/dsh/local-services.ts)校验外部参数后再写配置。插件作者使用的接口见 [SDK](../plugins/sdk/dsh.d.ts)，兼容范围和测试命令见[兼容性说明](../plugins/DSH-COMPATIBILITY.md)。

### 沿一条事件找代码

对话按 [Heart 更新说明](https://beings.town/changelog/1J9SutONGHoX6hHzGICkR)分开用户原话和场景信息。普通发送、插话、排队和重试在无直传图片时把原话放在 `message`，房间由 `scene_id` 标识。客户端直接用 `scene_meta.guide` 字符串传递 Portal、斜杠命令、事项、主题、智能 UI 和附件说明。该版日志把此字段列为即将加入，旧服务可能忽略。客户端只在读取历史时处理旧前后缀。

[发送状态](../desktop/shared/chat/guide.ts)按房间记录服务已接收的说明。内容相同就省略，临时说明结束后恢复桌面基础说明，Web 和 Home 用空串清除。页面重新加载后，首条普通消息也会显式清除上次的临时说明。桌面[主进程](../desktop/main/chat/proxy.ts)核对房间和客户端身份。附件消息 ID 或事项来源标识走 `scene_meta.client_ref`，历史缓存从场景信息中提取附件或图片引用。两者同时存在时，附件占用 `client_ref`，事项来源标识保留在 `guide` 正文中，长资料分页后仍可从历史定位原消息。桌面单轮说明包含 Portal 提示和原件路径。合计超过 900 个 UTF-16 单元或 JSON 字符串编码后超过 3,400 字节时，[本机内存](../desktop/main/chat/scene-guide.ts)保留最近 32 份长资料。Being 可通过 Portal 的 `portal_client` 调用 `scene.context`，按返回的 `next_id` 续读，每页最多 8,000 个单元。引用仅限原账号、Being 和房间，断开后失效。Web 和 Home 没有本机分页通道，超限会保留草稿并提示缩短。

桌面主对话和 Web 通过 [Heart 消息协议](../desktop/shared/chat/content.ts) 直传 PNG、JPEG、GIF 和 WebP。`POST /api/chat/stream` 的 `content` 数组在有文字时以 `text` 块开头，之后按选择顺序放入 `image` 块，每块包含 `media_type` 和纯 Base64 的 `data`。直传图片跳过附件网关、解析和路径登记。拒收后保留桌面发件箱重试，不自动改走解析。Home 沿用 `message` 和 `attachments`。

客户端将含内联附件的单次 JSON 请求限制在 128 MiB。选择文件时先估算 Base64 总大小，发送前再核对编码后的请求大小。桌面发件箱保存原始图片字节，发送时才编码。桌面与 Web 图文消息的 `scene_meta.client_ref` 使用 `img_` 加 UUID，回执按房间和引用匹配。桌面混发文档时，只有文档进入网关，图片和文档说明随同一条请求发出，有网关消息时沿用 `msg_` 引用，只有本地原件时使用发件箱生成的 `doc_` 引用。升级前已上传的附件继续原事务。

旧版 Heart 有时只回传图文消息的文字。回执缺少附件引用时，客户端在同一房间内查找发送后新增的历史记录。仅当非空文字一致、时间相差不超过两分钟且只有一条已发出的图文消息符合条件时，才把历史序号绑定到原气泡。同批回执先按明确的 `client_ref` 分配图片，按文字匹配的记录会标记来源。后续页面出现明确引用时，[历史同步](../desktop/renderer/chat/history/sync.ts)会同时纠正气泡和 IndexedDB 中的归属，保留原来的纯文字消息。运行 `node tests/attachments/attachments-electron.mjs` 核对发送和重载后的气泡数量与图片。

[发件箱](../desktop/renderer/chat/runtime/outbox.ts)在打开队列编辑器之前先把草稿写入 IndexedDB。草稿即使为空也暂停发送，刷新、重开或换房间后仍可继续编辑。刷新时若输入还在等待写入，当前标签页在 `pagehide` 时将未提交的草稿暂存于 `sessionStorage`。恢复时核对账号范围、房间、排队记录和版本，只补回仍在暂停的同版草稿。保存后只发送修改稿，Esc 恢复原稿排队，取消排队则删除记录。[队列存储](../desktop/renderer/chat/runtime/queue.ts)在同一个读写事务中核对记录版本并提交变更。多页同时领取时，只有成功写入发送状态的页面会提交请求。

图片预览以 Blob 保存在本机，按历史缓存范围、历史版本、房间和引用读取。桌面端收到回执后若预览写入失败，会提示用户并保留发件箱中的图片。重启时只重试保存预览，不重发消息。缺少引用的旧图文历史保留文字和图片占位。搜索、最近提问和事项来源只读取文字。

桌面主对话选中其他附件时，[主进程](../desktop/main/chat/downloads.ts)登记原件及所属账号、Being 和房间。消息入队后，主进程在本机保存这份登记，重启后发送前仍要核对文件校验值。客户端只把上传成功的文件登记到网关。上传失败（包括申请上传地址时返回 `415 UNSUPPORTED_TYPE`）、创建附件消息失败、登记解析任务失败或解析资料不完整时，客户端仍将已核验的本地绝对路径放进 Heart 的 `scene_meta.guide`。已登记的任务在排队、重试或解析时持续轮询，刷新后复用任务，用户可以手动取消。解析成功的文件同时附上解析资料。刷新后恢复未投递消息，或用户手动重试已被拒绝的消息时，如果无法读取网关附件记录，桌面端沿用原消息引用并发送核验过的本地路径。Being 接受消息后，即使网关无法记录投递结果，客户端也会用已有卡片或发件箱中的上传记录显示附件，刷新后仍可查看。已核验原件的文件和音频卡片不显示解析失败标记。多份文档沿用原顺序编号，整条消息只发送一次。用户没写正文时，客户端用文件名摘要提交，纯图片消息仍使用图片块。使用本地路径发送的文档若没有网关卡片，客户端会在本机历史中保留文件名，文档内容和绝对路径不写入预览缓存。

部分 Heart 会忽略 `scene_meta.guide` 或在历史中省略 `client_ref`。原件核验通过后，主进程在同一条消息的正文或图文说明末尾附上[本轮路径和附件引用](../desktop/shared/chat/guide.ts)。解析成功时，解析资料仍走场景说明或分页，附注提供原件路径，供看不到说明的 Being 读取。读取用户历史时，客户端优先采用显式引用，缺失时从附注恢复引用，缓存、显示和向插件返回正文前移除附注。历史中的路径不用于授权访问文件。

路径可能包含系统用户名和目录名。Heart 历史会保留附注，旧版客户端可能直接显示。附件网关及对象存储不会收到本地路径。已变更或无法核实的原件不带路径，也没有解析资料时用 `null` 标记对应序号。在 `guide` 中，长资料分页时优先保留路径，路径列表过长时移至分页资料开头。修改原件仍需用户明确要求和本机写入权限。只有对话请求明确被拒时才提供投递重试，并显示 HTTP 状态码。投递状态不明时，发件箱按房间、引用和实际提交的正文核对历史，不自动重发。运行 `node tests/attachments/attachment-fallback-electron.mjs` 核对无正文发送和刷新恢复。

[输入草稿](../desktop/renderer/chat/runtime/composer-draft.ts)管理输入和附件。切换场景时，输入框、待发附件与发送目标同步切换，历史读取按顺序更新共享游标。附件与发件箱使用同一账号范围。[流处理](../desktop/renderer/chat/runtime/stream.ts)为每个会话持有一份[轮次状态](../desktop/renderer/chat/runtime/stream-turn.ts)。[发送](../desktop/renderer/chat/runtime/send.ts)提交消息后，[读取器](../desktop/renderer/chat/runtime/stream-reader.ts)负责 SSE 与轮询回放。只有当前读取器能推进游标。连接断开后，[等待回复](../desktop/renderer/chat/runtime/reply-wait.ts)仍可通过历史记录找回回复。[停止操作](../desktop/renderer/chat/runtime/stop.ts)处理主动中止。

参考 [DeepSeek Harness 的流式回复处理](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/api/session-controller/src/client/sessions/assistant-stream.ts)，客户端按会话跟踪提交顺序，迟到的旧回执不能覆盖已受理的新消息。插话返回 202 时继续读取原来的流。插话开启新流时，旧轮次结束等待并保留已有进度。

客户端按 `scene_id` 分配事件，读到 SSE 连接关闭为止。`message_stop` 只结束当前一段。HTTP 202 表示消息已排队，原流结束不能单独判定排队消息没有回复。

HTTP 200 的流结束后仍未收到最终回复时，先查 `/api/stream/active`。相同 `stream_id` 且 `finished:false` 时从已读游标继续回放。返回 204、`finished:true` 或另一个流 ID 时，重新查询历史。提问有历史序号时，只在同一场景中从该提问查到下一条提问之前，按顺序匹配最终回复、中断或取代标记。完整查询后没有结果才提示「这一轮没有产出回复」并释放队列。查询失败或分页中断时保留限时等待。客户端不会自动重发，已经执行的工具操作不会回滚。

[消息写入](../desktop/renderer/chat/runtime/transcript.ts)统一处理实时事件、回放和历史恢复，只提交当前轮次的缓存文本。[活动视图状态](../desktop/renderer/chat/runtime/stream-activity.ts)汇总思考和进度提示。[调度器](../desktop/renderer/chat/runtime/scheduler.ts)随会话释放监听和计时器。聊天组件和读取 `@context`、`@scenes` 的[后台窗口](../desktop/main/chat/client-context.ts)共用[缓存范围](../desktop/shared/chat/history.ts)，同一 Being 下的不同已关联账号各自读取自己的记录。

普通工具错误只标黄该次调用，展开可查看原始结果。Heart 对已匹配的 `portal_work` 调用明确返回工具循环中断时，当前轮次仍允许 Being 给出最终说明。若流结束时没有回复，客户端显示调用中断并提示先核对事项回执，释放发送队列。单次工具失败、阶段结束或单独的 SSE 结束都不能证明派发失败。桌面有活动轮次、错误或超时时，刷新按钮使用当前会话协调器同步历史，保留现场。迟到的最终回复可以更新同一轮的状态，刷新不会重发请求。

[历史同步](../desktop/renderer/chat/history/sync.ts)在旧服务上先读取最近一页，立即合并原游标及之前的缺失记录，再从原游标补拉。补拉失败时保留原游标和已补回的记录。`history_epoch` 改变时移除旧版已结束的流式回复，清空各场景的表单选择和单次编辑意图，保留在途回复、待发消息和文字草稿。表单和消息块的存储键按版本隔离。未提供版本的服务沿用原键。

流式显示、回放、历史和搜索共用 [Being 回复正文规则](../desktop/renderer/chat/models/being-reply.ts)。当回复开头的 `<thinking>` 块闭合且下一行有正文时，界面只显示正文。用户输入和原始历史保持不变。

[队列界面](../desktop/renderer/chat/components/composer-queue.tsx)管理编辑和焦点。桌面端在排队、上传和解析时就显示文档卡片，文件名、类型和大小位于提问上方，进度和取消按钮在下方。只发文件时省略重复的文字摘要。已在对话流中显示的文档和提问转为正式消息时不再播放入场动画。桌面端在聊天面板内挂载和定位[待发消息预览](../desktop/renderer/chat/components/composer-queue-content.tsx)，保留原文换行，长文在预览框内滚动。[发送队列](../desktop/renderer/chat/runtime/outbox.ts)按 Being 协调跨会话的发送顺序、附件重试与取消。[本地存储](../desktop/renderer/chat/runtime/queue.ts)只保存尚未确认的消息。[请求层](../desktop/renderer/chat/runtime/transport.ts)并行预取活动流和历史页。[恢复逻辑](../desktop/renderer/chat/runtime/recovery.ts)判定连接状态，按会话区分历史事件和本轮事件。[历史同步](../desktop/renderer/chat/history/sync.ts)管理分页、游标和缓存。[本地记录](../desktop/renderer/chat/history/history-cache.ts)按账号和历史版本隔离。用户确认后，旧库只向一个账号补入缺失记录。版本变更后从头同步，按搜索结果定位消息时保持增量游标不变。[历史合并](../desktop/renderer/chat/history/reconcile.ts)把本地回显与持久化消息配对。探测失败时，保留当前流的恢复机会。

桌面聊天的[请求分类](../desktop/shared/chat/network.ts)区分超时、网络连接失败、凭据验证失败（401）和权限不足（403）。主进程等候响应头最多 30 秒，收到响应头后取消计时。只有本机生成的错误带 `X-Portal-Chat-Error`，上游状态码、Content-Type 和正文原样转发。排查时在 `client-runtime.log` 对照 `[chat-network]` 和 `[chat-proxy]`。后者记录来源、路径、方法、阶段、耗时、状态码、分类和可用的网络错误码，不记录查询参数、凭据或正文。超时后先刷新历史确认投递结果。运行 `node tests/chat/chat-sessions-electron.mjs --send-errors` 核对提示和重试次数。

[场景协调器](../desktop/renderer/chat/runtime/scenes.ts)在首次恢复、切换场景和手动刷新时读取场景缓存。空闲轮询只检查活动流和增量历史，空结果不重载旧正文。初次向空时间线插入历史时，直接追加已排序去重的记录。已有消息时仍按序号和本地回显合并。

顶部状态表示自主活动，单次回复结束即收起，即使同一连接仍在等待后续事件。侧栏状态表示当前对话，失败提示保留 6 秒，消息和对话列表仍保留失败记录。普通发送请求超时后释放输入并主动读取历史，仅在历史中确认原问题和对应回复后撤销超时提示，恢复查询不重发请求。

[对话图片](../desktop/renderer/chat/styles/_media.scss)按 `--chat-image-tile-size` 预留 80 × 80 CSS 像素，加载占位、直传图片和附件缩略图共用尺寸。缩略图用 `object-fit: cover` 居中裁切，点击查看原图。宽度与容器上限分别声明，避免按内容收窄的气泡受原图比例影响。运行 `node tests/attachments/chat-media-layout.mjs` 核对横竖图加载前后的尺寸和文字位置。

桌面端的 Markdown 文件链接和工具产物由 [LocalFileLink](../desktop/renderer/shared/components/local-file-link.tsx) 在首次渲染和滚回时直接显示完整卡片。检查结果返回前禁用预览，确认文件可用后才启用本地文件菜单。文件缺失或恢复时保留卡片尺寸，避免推移同一条回复的后续段落。运行 `node tests/chat/chat-history-window.mjs` 验证主动推送中多张卡片的检查前后位置，运行 `node tests/preview/local-file-preview-electron.mjs` 验证删除和恢复。

桌面端在正文缓存窗口内预取附件清单，后台最多同时预取 3 条，窗口变化时移除尚未开始的旧请求。气泡挂载时复用已有请求，文件正文仍在打开时读取。文件卡片占位和实际卡片共用高度。若屏幕顶部只显示部分加载占位，[阅读位置控制](../desktop/renderer/chat/hooks/use-message-scroll.ts)以其后可见的消息为锚点，避免替换占位时丢失阅读位置。参考 [DeepSeek Harness 的翻页定位](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/ui-chat/src/client/chat/use-chat-navigation.ts)。运行 `node tests/chat/chat-payload-memory.mjs` 验证延迟返回的多文件清单和来回滚动。

后台同步最新提问、待投递记录和进行中的传输。[附件读取器](../desktop/renderer/chat/attachments/services/messages.ts)按账号共享请求，最多缓存最近写入的 100 条详情；文件附件统一为固定高度紧凑卡片（点击打开预览抽屉或弹窗），音频转写预留固定双行槽位，已加载的附件卡片、图片缩略图字节、直传图片预览、已完成生图快照与音频转写在虚拟列表滚回时直接复用有界内存缓存，不再退回延迟占位。[图片预览缓存](../desktop/renderer/chat/attachments/services/image-preview-cache.ts)为网关缩略图和直传图片分别设置 24 MiB 的字节预算，单组超出预算时只供当前视图使用。直传图片在本地事务提交后才进入缓存。发送队列移除条目时释放上传文件引用和队列操作，失败待重试的条目保留文件。已挂载的图片预览在卸载时释放本地对象 URL。

[任务监听器](../desktop/main/subagent/tasks.ts)关注 `ledger.json` 和 `task-*.jsonl`。任务目录尚未创建时只跟踪通往它的下一级目录，避免其他日志写入触发任务和事项刷新。

以聊天工具回执为例。实时事件与重放事件进入同一个 `applySceneEvent`。流实例把 `tool_result` 交给 `RunActivity`，由 `completeToolActivity` 匹配调用标识。仍有并发工具未结束时，界面继续显示执行状态。回复结束只会结束思考记录，未收到结果的工具仍待确认。

修改回执匹配时从[工具测试](../tests/chat/tool-activity.test.ts)开始。修改快照或恢复时看[活动记录测试](../tests/chat/run-activity.test.ts)和[流式恢复测试](../tests/chat/chat-activity-recovery.test.ts)。界面行为在 `pnpm run build:chat` 后用 `node tests/chat/chat-sessions-electron.mjs` 验证。

### Agent 任务运行时

[构建脚本](../scripts/prepare-portal-runtime.mjs)按[锁文件](../scripts/portal-runtime/lock.json)核对解释器和 Python wheel 的 SHA-256。Python 3.12.14、Node.js 24.22.3 和 Python 依赖版本与 DeepSeek Harness 的 [primary-runtime](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/scripts/primary-runtime/lock.json) 一致，随包保留[上游许可](../scripts/licenses/deepseek-harness/LICENSE)。客户端和 Pi 各有一份 pnpm 锁文件。打包后，插件安装、Kit、受管执行器与任务环境使用同一版本的 pnpm。插件安装分为读取清单和用户批准后的可选构建两个阶段。

[主进程](../desktop/main/portal/task-runtime.ts)按运行时 ID 部署到用户目录下的 `portal-runtimes`，保留旧清单的读取能力。运行时内的 `runtime.json` 记录 Python 分发包版本、Node、pnpm 和 Pi 入口。[内置执行器配置](../desktop/main/portal/config.ts)向 Pi 说明可用工具。导入的自定义配置和用户已有的附加提示保留原值。

前后台 Portal 和工作区 MCP 的搜索路径优先包含内置解释器。[启动环境](../desktop/main/platform/runtime-environment.ts)清除宿主的 `PYTHONHOME`、`PYTHONPATH`、`PYTHONEXECUTABLE`、`PYTHONPLATLIBDIR`、`NODE_OPTIONS` 和 `NODE_PATH` 等覆盖项。`portal_exec` 仍优先使用项目的虚拟环境和本地命令。主对话在 Portal 已连接时才提示可用的内置工具，执行仍受当前权限限制。[Kit 安装器](../desktop/main/kits/install.ts)使用内置 Python 创建虚拟环境。第三方依赖可能需要另行下载。macOS 使用应用包内的隔离 Python 识别旧服务并恢复崩溃后残留的 Portal。Windows 构建保留 [libuv 补丁](../scripts/portal-runtime/libuv-appcontainer.patch)以支持 AppContainer 管道。沙箱中的 [pnpm 启动脚本](../scripts/portal-runtime/pnpm.cmd)先调用 Node 原生 realpath。若 Windows 拒绝查询完整路径，只在 Portal 已确认的工作目录内逐级检查路径，遇到符号链接或不可访问的目录就停止。Windows 沙箱下的 pnpm 使用项目内的 `node_modules/.pnpm-store`，避免从共享存储创建指向项目的目录链接。构建时给随包的 pnpm 加入适配，让沙箱内生成命令入口时也使用同一套路径检查。

[Kit 运行时](../desktop/main/kits/runtime.ts)在 Unix 上通过用户目录的 `kit-runtime` 链接定位随包解释器，启动桌面端时更新链接。Windows 通过 Portal 的搜索路径解析通用命令。应用位置改变后，即使旧副本仍在，桌面端也会迁移有安装收据且精确指向上次随包解释器的命令。对使用该解释器创建的 Kit 虚拟环境，只更新 `pyvenv.cfg` 和对应的解释器链接，保留已安装的依赖。独立虚拟环境、其他命令和无收据的导入项保持原样。单个 Kit 写入失败时继续迁移其余项，并在本地连接配置中保留旧解释器的定位信息，供下次启动重试。

### 工具审批

[主进程审批队列](../desktop/main/chat/approval-dialogs.ts)仅在内存中保留当前连接仍在等待的调用。一次展示一条，按请求 ID 答复。收起弹窗或隐藏窗口不会结束请求，重新打开时读取当前操作。权限变化后重新核对待审批请求。用户从本机操作卡切换到「完全访问」并成功保存后，只放行发起切换且跟随 Portal 的那一步，其他请求重新生成审批 ID。停止任务、退出或切换连接时取消，客户端不重放操作。

执行器通过 [AgentAdapter](../desktop/main/agent-bridge/types.ts) 的 `confirmApproval` 请求人工确认，负责撤回调用、核对待执行操作与权限范围。Portal 在执行前重新解析文件目标，DeepSeek 重新读取工具参数。新建通过 `onCreated`，续跑通过 `AgentTurn` 返回可选的 `WorkRunPolicy`，仅供显示实际策略。

[基础审批弹窗](../desktop/renderer/app/components/permissions.tsx)由桌面壳展示。待你处理仍负责求助、阻塞和验收。工具审批不会代替交付验收。

升级需同时构建 heart-portal 子模块与桌面端，旧 Portal 的 70 秒上限会提前断开。

[本地能力审批](../desktop/main/capabilities/policy.ts)按已解析的操作区分发现、读取、写入、执行和删除。静态目录和帮助不访问用户数据。每次询问模式下，业务读取和普通写入按操作确认。已有专门确认的删除等操作由资源处理器展示一次影响范围。保留的用户命令和结构化调用都经过同一个能力运行时。连接切换时递增请求代次并取消等待，已提交的写入通过回执核对。来源会话由传输元数据指定，旧调用缺失元数据时只能引用已知会话。后台进程按来源会话隔离，Pi 工具桥另有自己的任务实例和工具白名单。

文件工具在「每次询问」下先解析实际路径。工作区外读取、列目录、搜索和敏感文件读取都需单次授权。文件修改审批绑定目标、版本或新建条件，文本修改展示有限长度的前后对照。符号链接目标变化时重新确认，内容变化时返回 `file_conflict`。完整访问仍可显式传 `expected_sha256`。系统回收站仅通过桌面主进程处理普通文件，失败保留原件。

### 客户端能力运行时

Heart 通过 MCP 使用 `portal_client`。传 `{}` 查询当前客户端的能力，传 `{"operation":"/help"}` 还会列出 Portal 本机工具。传 `{"capability":"context"}` 查看操作，再用 `{"capability":"context","operation":"context.read.help"}` 查看参数和示例。目录每次从已认证的桌面连接读取，帮助不读取业务数据，也不代表获得授权。`tools` 指定各能力的工具入口，`services` 只描述客户端能力，`portal_services` 单独说明 Portal 原生工具和连接器。

[主进程组装](../desktop/main/app/desktop-commands.ts)显式注册 Work、Scene、Context 和 Plugins。[能力运行时](../desktop/main/capabilities/runtime.ts)负责目录、校验、调用范围、审批调度和超时。新增能力时在领域目录用 `defineCapability` 声明方法、Schema、副作用和处理器，再在组装处注册。业务模块持有资源、确认、事务和回执。Work 使用专用适配器复用分组帮助、输入校验和业务处理器。插件操作仍受启用状态、manifest、记录版本和请求 ID 约束。

[传输层](../desktop/main/portal/client-server.ts)校验认证、连接代次与请求结构，绑定来源会话，断连时取消等待。主对话的能力入口与私有审批、系统回收站、执行目录校验和任务专属 Home Web 通道分开。Portal 在工作区外启动子任务前，通过私有 `workdir-check` 发送解析后的路径。Work 按当前 Being 核对托管目录或已登记项目，校验失败时禁止启动。子任务使用独立的工具白名单。关闭 Shell 后仍能发现客户端能力，执行操作同时受 Portal 和桌面设置限制。异步操作可以返回[回执](../desktop/shared/capabilities/types.ts)，用 `request_id` 和 `suggested_call` 指引查询。写入超时后先查业务状态，运行时不会自动重放。

审批等待不消耗执行超时。断开连接或切换 Being 时，运行时立即结束等待，忽略迟到的结果。资源处理器在提交前检查取消信号，已完成的提交由资源方保留。插件的 `plugins.describe` 返回当前权限允许的查询和操作帮助，示例可直接传给 `portal_client`。

### 内置 being-skydive 悬浮栏

macOS 和 Windows 的[桌面输入框](../desktop/renderer/chat/components/composer-dock.tsx)在发送键旁显示 being-skydive 按钮。[显示器与鼠标指针图标](../desktop/renderer/shared/icons/being-glyphs.tsx)尺寸为 22 × 22 像素，线条颜色与加号一致，按钮大小和间距沿用输入框的设置。点击后由当前对话的宿主调用启动器，保留草稿和附件，不经过聊天发送队列。Web 不提供此入口。

[启动器](../desktop/main/app/skydive.ts)通过具名 IPC 接收原对话的 `delivery_scope`，在设置事务队列中核对当前连接归属，再从 `store.connection` 读取登录信息。切换账号或 Being 后，旧请求无法启动或聚焦新账号的悬浮栏。支持普通 Being 链接和 Home 的 `loom_token`。Being ID 需为 1 至 128 位，Token 需为 16 至 2048 位且符合上游字符限制。仅有 `relay_header` 的连接、已登出和无效凭据均在启动前拒绝。主进程只启动资源目录里的固定程序，通过标准输入首行发送 `{being, token, controlScope, theme}`。重复点击只发送 `focus`。更换账号、Being 或令牌以及撤销访问时关闭管道，悬浮栏收到 EOF 后取消任务并退出。

[内置入口](../scripts/skydive/parent.py)在子进程内把当前 Being 的凭据和桌面控制设置传给上游 `Engine`，通过 `BarBridge` 连接[原生界面](../scripts/skydive/surface.py)。标准输入传递登录、聚焦与主题消息，标准输出传递 `ready` 和任务摘要。macOS 另用文件描述符 3 传递桌面控制请求和响应。内置版本不启动上游的本地 WebSocket 服务。客户端切换主题时，主进程通过标准输入发送 `{theme}`。悬浮栏、权限页和状态提示根据 `theme` 中的 `preset`、`ink`、`surface` 和 `accent` 实时更新配色。

悬浮栏沿用客户端[悬浮输入框](../desktop/renderer/chat/styles/_floating-composer.scss)的尺寸、圆角和控件间距，在屏幕可用区域顶部居中打开，默认关闭麦克风。开启语音时，左侧设置齿轮隐藏，文字框仍可编辑。停止监听后齿轮恢复。语音识别完成时引擎直接提交指令，[构建适配](../scripts/skydive/build.py)将该条本地消息的角色标为 `transcript`。界面只在输入栏底部展示原文，不回填草稿、不重复提交，也不将转写事件发回客户端。回车和发送按钮共用文字提交路径。新指令沿用上游的中断行为。

任务状态和回复组成与输入栏等宽的详情区，跟随悬浮栏移动，底部空间不足时移至上方。状态栏允许鼠标事件穿透，回复区独立接收滚动和点击。点击回复正文或旁边的「×」只收起回复。点击输入栏最右侧的「×」退出整个悬浮栏。

执行模型默认使用 `qwen4-35b-a3b`，规划模型默认使用 `deepseek-v4.1-flash`，规划思考关闭，画面分辨率为中档。`parent.py` 从上游的 `MODEL_CHOICES` 和 `PLAN_MODEL_CHOICES` 中排除 `gpt-6.1-terra`，设置窗口和本地配置共用过滤后的列表。每个账号与 Being 的选择保存在 `models-<controlScope>.json`，加载时仅将不可用的选项恢复为对应的默认模型。更改模型不会触发桌面授权。

用户打开麦克风后，悬浮栏优先用 16 kHz 单声道采音，设备不支持时按原生采样率采集并重采样。[打包配置](../scripts/skydive/being-skydive.spec)随程序分发 Silero VAD 模型和 ONNX Runtime，在本地检测人声。若模型不可用，引擎会按音量检测。WSS 转写开启双遍识别和文本规范化，仅附带本次悬浮栏最近的对话文本，最多 8 条、每条 200 字、总计 800 字。建立连接或发送配置超时可重试一次，语音缓冲区最多容纳 80 个分包。主对话历史和输入框草稿不参与转写。

执行端通过 `start_task` 声明 `fast_model`、`extra_rules` 和 `max_actions`。办公模式每次接收一个动作，允许画面最长 15 秒，规划返回 `continue` 时保持正在执行的动作。游戏模式每批最多三个动作，画面时限为 1.5 秒。首步立即回执，后续动作间隔 120 毫秒。新批次会取消待执行动作，延迟执行前还会核对规划版本、模式和帧时效。本地诊断保留事件与数值，不写入规划指令、回复或提示原文。

收到 `ready` 后，[桌面壳](../desktop/main/app/shell-ipc.ts)收起悬浮输入并隐藏主窗口，随即释放设置事务队列。首次调用等待子进程退出，后续聚焦请求不重复订阅。子进程退出后唤回主窗口。客户端开始退出或安装更新时立即关闭桌面控制管道，取消待确认的同步。

内置入口订阅引擎事件。接管桌面时，将 `takeover` 转为管道消息 `{type: "task", goal}`。验收通过后，仅将角色为 `summary` 的 `message` 转为 `{type: "done", result}`。目标和结论各取首句，分别最多 160、240 个字符。空结论使用「任务已完成。」，不回传画面证据、操作记录、截图或普通聊天。主进程只在本次会话内存中汇总，未收到结论的任务标为「未确认完成」。

单次发言、停止语音、任务结束或收起结果提示都不会唤回客户端或触发同步。退出整个悬浮栏后，主进程等待子进程关闭并读完标准输出，再恢复客户端。仅在正常退出且本次存在桌面任务时展示一次汇总预览。

主进程用同一组任务和结果生成预览与消息正文。[确认框](../desktop/renderer/shared/components/confirmation-dialog.tsx)固定标题、接收方和操作按钮，任务列表从首项开始独立滚动。其他纯文本确认框沿用原布局。用户确认后由[原对话](../desktop/renderer/app/hooks/use-chat-bridge.ts)校验对话来源及会话 ID，通过已有消息队列发送一条消息，保留输入框草稿和附件。取消、连接失效或对话已切换时不发送。

内置版本只在运行时内存里使用凭据，跳过上游独立版的配置文件和凭据库。执行与规划连接 `wss://101.132.86.87/skydive/{being_id}/cua/ws/cua`，语音转写连接 `wss://101.132.86.87/voice/{being_id}/api/v3/sauc/bigmodel_async`。两条路由均使用 Bearer 鉴权，拒绝重定向。

桌面控制默认关闭。主进程对客户端配置目录、Home 账号 ID（普通链接为空）和包含 Being ID 的服务端点计算 SHA-256，生成 `controlScope`。开启后，悬浮栏在本机创建空文件 `control-<controlScope>.enabled` 作为授权标记，重启或刷新令牌时沿用同一选择。用户可在权限页查看当前 Being ID、修改开关或打开本地任务日志。保存成功后界面和执行器才应用新状态。关闭开关并保存会删除当前范围的标记，保留 Being 的系统权限。

macOS 由 Being 主进程复用[辅助功能和屏幕录制权限](../desktop/main/computer/mac-access.ts)，另检查「输入监控」以读取 Esc 键的按下状态。只有用户手动开启并保存时，`authorize` 才会按缺失项请求系统授权。权限未齐时提示用户为 Being 补齐权限并重新打开客户端。已开启时，启动检查 `check` 和每轮执行前的 `arm` 只检查权限。麦克风和语音转写仍由 Skydive 处理。Windows 沿用上游的桌面设备实现。

macOS 启动器为每个子进程创建私有双向管道（`fd 3`）。[子进程适配器](../scripts/skydive/mac_desktop.py)和[主进程](../desktop/main/computer/skydive.ts)按行交换 JSON，用 `id` 匹配请求与响应。主进程将管道绑定到子进程 PID 和当前 `controlScope`，核对授权标记后由 `arm` 分配轮次编号 `turn`。设备请求必须属于当前轮次。意图识别可先请求[主屏截图](../desktop/main/computer/skydive-capture.m)，主进程过滤自身和 Skydive 子进程的窗口，丢弃过期轮次的截图。收到 `takeover` 后才允许[键鼠输入和剪贴板粘贴](../desktop/main/computer/skydive-input.m)。原剪贴板内容留在原生模块内，仅在粘贴期间未被其他操作修改时恢复。

按下 Esc 时，主进程先结束当前轮次，释放按键和拖动中的鼠标按钮，清理临时剪贴板，再通过 `{escape: turn}` 通知子进程停止任务和语音监听。开关状态保持不变。轮次结束、切换 Being 或管道断开时也会清理输入状态。会话断开后，子进程终止待处理的设备请求并退出。

[构建脚本](../scripts/prepare-skydive.mjs)核验[上游源码](https://github.com/wpyNJU/being-computer-use/tree/1173d8537fa48aaa94254ef982b923e33b217182)归档，将 Portal 锁定的 Python 单独解压到临时目录，避免构建缓存写入随包运行时。构建使用锁定的[依赖包](../scripts/skydive/requirements.txt)。首次构建需要访问 GitHub 和 PyPI。构建时先运行[原生离屏测试](../tests/app/skydive-native.py)，用模拟凭据、设备和网关验证登录隔离、授权保存与撤销、任务事件筛选和空结论处理，再按[客户端的 PyInstaller 配置](../scripts/skydive/being-skydive.spec)打包。macOS 子应用独立签名，用户无需安装 Python。

打包后使用 `node tests/updates/packaged-resources.mjs` 验证离屏启动和登录管道，使用 `node tests/chat/composer-commands.mjs` 核对按钮和草稿。macOS 可用 `node tests/app/skydive-electron.mjs` 验证真实窗口的隐藏和恢复、切换 Being 和退出。该测试注入模拟任务事件，通过本地服务核对取消、确认及消息正文。

升级悬浮栏后，用独立测试配置核对开关。将悬浮栏分别移到屏幕顶部和底部，打开「连接与权限」，检查标题、说明和底部操作均完整可见。先开启后取消，重新打开设置应保持关闭。再开启并保存。macOS 缺少权限时，核对提示中的应用为 Being，补齐权限并重新打开客户端后再次保存。分别重开悬浮栏和重启客户端，确认开关保持开启，授权有效时无重复系统请求。切换到未授权的 Being 应保持关闭。切回原 Being，关闭开关并保存，重启后应保持关闭。此项检查无需发送任务。

### Being 和内置子代理如何操作本机

[发送队列](../desktop/renderer/chat/runtime/outbox.ts)记录命令版本。升级时，旧版待发消息的 `/computer` 仍指向云电脑，即使任务正文以英文 `use` 开头。恢复时将该命令改为 `/cloud`，保留正文。已经尝试过发送的消息仍用原文核对历史。编辑排队消息和直接发送时都会检查本机操作是否可用、是否填写任务，以及是否同时指定了云电脑。校验失败时保留原草稿或队列记录。

[Portal Computer](portal-computer-use.md) 在桌面对话中提供 `/computer use`，可与 `/subagent` 组合。主进程在有随包驱动时注册 `computer`，并在本地连接文件声明 `computerProtocol: 1`。主对话优先使用 `tools.computer` 发布的 `portal_computer`。只有通用入口时，`portal_client` 接受 `capability=computer`，也能从 `computer.*` 操作名推断能力。两种入口共用授权、来源对话校验和图片处理。聊天代理在长附件分页时仍将本轮批量操作示例、后台操作和草稿保护要求放进首段说明。有来源会话的内置 Pi 子代理通过任务工具桥使用同一工具，任务 ID 由 Portal 绑定。

[操作定义](../desktop/main/computer/operations.ts)与帮助共用 Schema。[主进程](../desktop/main/computer/capability.ts)串行处理授权及动作，将控件快照绑定到连接代次、Being、当前会话与任务。沿用 Portal 权限。两端都允许「完全访问」时直接执行。「每次询问」下可按次批准或授权本轮本机操作。[聊天代理](../desktop/main/chat/proxy.ts)按账号和对话识别唯一进行中的发送，提供仅在主进程内持有的中止信号。追问、流结束、取消或会话终态使授权失效。Pi 通过受信任务 ID 单独授权，显式要求逐次确认的执行器保持逐次确认。原生进程保存系统控件引用并在输入前核对窗口。切换会话、断开连接、锁屏或空闲超时会释放驱动和旧快照。执行结果不确定时，先观察再决定下一步。

[批量操作](portal-computer-use.md#合并已知步骤)复用单步 Schema。主进程在执行前校验整批参数，按整批申请一次授权。纯读取可以跨应用，包含动作时需要执行权限并锁定同一窗口。[批处理器](../desktop/main/computer/batch.ts)串行传递最新快照，每次调用驱动前后都核对取消状态、来源和执行权限。窗口暂不可读时可重读一次。macOS 只在确认尚未投递且能唯一识别原控件时恢复动作。草稿可用 `if_empty:true` 在原生输入前复核，遇到已有内容时跳过并停止。批次保留逐步回执和最终快照，默认不发截图，按需只在最后一步请求截图。

[本机驱动](../desktop/main/computer/native.ts)使用 macOS Swift、Windows UI Automation 或 Linux AT-SPI。macOS 的 [Swift 驱动](portal-computer-use.md#运行路径)静态链接进 `heart-portal`。Being 直接启动随包的 `heart-portal --desktop-computer`，只在 Being 主进程申请系统权限。设置页与工具都检查 Being 和 Portal 的实际可用性。先匹配再分页，主进程按完整控件控制回执字节数并更新续读位置。macOS 的单步观察和动作默认附目标窗口截图，可按次关闭。Portal 将 JPEG 或 PNG 从 JSON 中取出作为 MCP 图片块返回，内置 Pi 保留结构化分页信息。

[窗口预览](../desktop/main/computer/preview.ts)绑定当前 Being、对话和操作轮次或子代理任务。[桌面壳](../desktop/renderer/app/components/computer-preview.tsx)在对话右上角显示浮窗，使用预览 ID 确认显示、请求查看应用或结束预览。预览不改变 Being 的窗口层级。macOS 已授权屏幕录制时，主进程使用获准操作返回的目标进程和窗口启动实时预览。`screenshot:false` 只关闭本次工具回执中的截图。Portal 复核窗口归属，通过[独立管道](../desktop/main/computer/preview-pipe.ts)传输预览帧与独立指针的窗口相对坐标、动作类型和序号。实时帧和指针不会流入 MCP、模型、消息历史或工具回执。用户点击「查看应用」时，Portal 再核对正在共享的进程与窗口编号，只激活匹配的窗口。Windows 和 Linux 使用工具返回的单窗口截图。关闭浮窗后，本轮或本次任务不再显示预览，操作快照仍然有效。

macOS 普通操作优先后台执行，主对话与 Pi 都省略 `activate` 和 `foreground`。只有驱动在投递前确认菜单、对话框或原生事件需要焦点时，Portal 才按本次操作的权限自动切到同一窗口继续。模型不能主动提起指定窗口。若应用没有可读窗口，且没有指定窗口或快照，`computer.observe` 或 `computer.screenshot` 可传 `app` 和 `foreground:true` 请求重开一次。输入是否送达不明确时仅复查状态，不重放输入。

### Being 如何调用事项工具

`portal_client {}` 在 `tools.work` 中指向 `portal_work`。Work 的结构化查询、帮助和执行只走 `portal_work`。传 `portal_client {"capability":"work"}` 会收到入口提示。保留用户命令别名。`heart-portal work` 和 `portal_work` 在审批前生成相同的操作名和结构化参数，共用操作 Schema。

[本地连接文件](../desktop/main/portal/client-server.ts)保存端口、连接凭据和 `capabilityProtocol: 2`。Portal 和客户端一起升级。协议不匹配时调用失败，不降级到文本命令。关闭命令执行后仍可发现事项和会话工具，启动和续跑仍检查执行开关。完整参数、校验和回执由客户端按操作提供。[通道测试](../tests/chat/client-context-electron.mjs)核对目录中的字段约束和客户端帮助一致。

给 `task.note` 和 `task.ask` 传 `request_id` 时，写入和请求回执在同一事务中保存。同一 Being 和来源会话内，原参数重试复用已有结果，改动参数需换新 ID。

普通对话和 `/work` 共用 `portal_work`。用 `{}` 查目录，`{"operation":"task"}` 查分组，`{"operation":"task.create.help"}` 查单项。帮助调用允许空对象，不能带业务参数。[分组索引](../desktop/main/work/commands.ts)仅展示操作名、简述和必填字段。单项帮助返回完整的 `inputSchema`、`toolExample` 和适用的审批、分页与场景说明。每项的 [JSON Schema](../desktop/main/work/tool-schemas.ts) 描述内层 `input`。客户端用 [Ajv](../desktop/main/work/tool-input.ts) 在审批和派发前按同一份定义校验，拒绝未知字段，不自动转换类型。日期允许空字符串清除，`maxUtf8Bytes` 按 UTF-8 字节计。执行端仍核对权限、资源归属、模型可用性和版本。字段错误返回 `invalid_parameter`，按 `field`（如 `runs[1].item_id`）、`expected`、`allowed` 和 `suggested_call` 改正。创建和修改任务时，`project_id`、`parent_id`、`goal_ids` 分别映射到 `projectId`、`parentId`、`goalIds`。同一字段的两种写法值不一致时拒绝写入。

普通 `/work` 会在本轮附带[常用调用示例](../desktop/shared/work/tool-examples.ts)，与单项帮助共用参数结构。Portal 在工具目录中声明 `input.title`，创建目标和任务时必填。查询列表的 `scope` 不能传给创建操作。缺少目标标题时，客户端拒绝写入并提示修正参数、保留原请求 ID，帮助入口为 `goal.create.help`。引用具体任务时按引用意图提供说明。确认方案时为主进程返回的 `splitRef` 留出空间。进度浮窗按来源对话、消息序号和创建时间归组，展示同一请求直接登记的多条待办。

所有操作均可使用 `input`，无参数时可省略或传 `{}`。只需一个资源标识时仍可传顶层 `id`。仅支持字符串的调用方可传 `input_json`。三者互斥。若 Being 的 `act` 批量调用将 `input` 序列化为文本，Portal 对 Work 和 Computer 解码一层，结果必须是 JSON 对象，仍沿用原操作的参数检查和权限。下列查询中的 `work_…` 需替换为实际任务 ID。

```json
{"operation":"task.list","input":{"scope":"scene","limit":2}}
```

```json
{"operation":"task.get","input":{"item_id":"work_…","section":"requirements"}}
```

`task.list` 默认只列出当前对话需要处理的任务。默认查询为空时，`suggested_call` 提示用 `scope:"scene"` 查看对话进度。`scope:"all"` 跨当前 Being 的对话查询。`task.attention` 始终筛选待处理项。两者都接受整数 `limit`，范围 1–20，默认 20。[分页](../desktop/main/work/reads.ts)还受 8,192 字节限制。把 `next_cursor` 原样放进同一查询的 `cursor`，直到它为 `null`。分页读取任务详情时保留 `section`。

### 从编辑任务到验收

[事项存储规则](work-storage.md)列出配置文件、账本字段、工作目录、快照关系和恢复顺序。

参考 [Orca 的请求分发](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/main/runtime/rpc/dispatcher.ts)，[Work 请求管理](../desktop/main/work/requests.ts)统一处理任务创建、独立运行和续发的同键重试、参数冲突、取消和释放。预检期间断开会立即释放请求 ID。进入账本写入后，重试等待原操作完成。具体操作决定何时可独立完成并返回回执。[账本编辑](../desktop/main/work/runtime.ts)在串行事务内核对取消信号和当前 Being，已经提交给执行器的结果仍归原账本。

`task.create` 只登记任务，执行由 `run.start` 单独派发。主进程按 Being、来源对话和 `request_id` [核对创建回执](../desktop/main/work/items.ts)。相同参数的重试复用在途请求或已保存的任务，改参冲突会被拒绝。新请求只校验选定的执行器、模型和项目，只有本地项目表未命中时才查询导入项目。写入前收到取消或发现 Being 切换就停止创建。写入开始后，任务和回执一起落盘，成功后才通知界面。

带 `request_id` 的创建请求等待约 6 秒后，如果已进入写入阶段但还没收到确认，工具返回 `pending`。仍在校验的请求保留原超时和取消机制。收到 `pending` 或超时后在原对话调用 `task.create-status`，传入原 `request_id`。工具未携带对话时，沿用原 `scene_id` 或 `splitRef`。`created` 返回 `item_id`，`pending` 表示仍在处理，`unknown` 表示当前没有回执，可用原 ID 和原参数重试。`deleted` 表示原任务已删除，重试不会重新创建。

已有任务用 `run.start` 传 `item_id` 派发。准备阶段也返回 `starting`。收到 `starting` 或 `unconfirmed` 时，按回执的 `suggested_call` 用 `run.status` 传 `item_id` 和原 `request_id` 核对该次派发。仅传任务 ID 查询最近一次派发。`queued` 表示已排队，会自动启动。原有的 `dispatch_id` 仍可用于派发，与 `request_id` 互斥。

独立开会话用 `run.start-session`。续发用 `run.send`，`task_id` 取自 `task.get` 返回的 `latest_run.id`（`agent_…` 或 `sub_…`），新要求放入 `message`。每次新操作指定独立的 `request_id`，由 1–80 个英文字母、数字、下划线或连字符组成。同一次重试保持 ID、对话和参数一致。独立开会话和续发省略 ID 时客户端为本次调用生成一个，分别发起的无 ID 请求仍算两次操作。

独立会话与续发在[提交前登记请求](../desktop/main/work/runs/requests.ts)，确认后保存执行标识。等待约 6 秒仍未收到最终回执时，只有请求意图已落盘且通过最后一次取消检查，工具才能返回 `pending`。预检期间仍受调用方超时限制。可用 `portal_work` 传 `{"operation":"run.request-status","input":{"operation":"run.send","request_id":"follow-up-1"}}`，开会话时把内层操作改为 `run.start-session`。查询只读，按 Being、来源对话、操作和请求 ID 隔离。

| 状态 | 客户端已知事实 | 调用方操作 |
| --- | --- | --- |
| `pending` | 仍在准备、提交或保存回执 | 等待后再查 |
| `submitted` | 已确认提交，返回 `task_id` 和可用的 `turn_id` | 沿用原执行，另查执行结果 |
| `unconfirmed` | 有提交记录，进程中断或回执不完整 | 核实原生执行记录，不换 ID 重发 |
| `unknown` | 这个范围内没有回执 | 先核对范围，再按原 ID 和参数重试 |

摘要查询优先读本地任务和已收集的轮次，只向对应执行器核对必要的会话。实时状态读取最多等待约 2 秒，超时保留已知提交状态或标记未知。派发和续发要求核实的状态缺失时停止提交。导入项目仍需检查目录授权及别名。

[事项查询](../desktop/main/work/queries/tasks.ts)为对话进度和 `task.list` 的 `scope="scene"` 共用关联范围。主进程优先在同一对话的用户消息中核实 `sourceRef` 或确认方案的 `splitRef`。自然语言委托没有回传标识时，只有同一账号、Being 和对话恰有一轮发送仍在进行，且最近 100 条历史中该轮原文摘要唯一匹配最新一条用户消息，才记录其序号。请求释放时清除临时摘要。创建时核实的消息保存在 `chatSource`，后续按对话和消息序号去重写入 `chatUpdates`。原来只记录了来源对话时，后续补充不会覆盖原始来源。显式引用优先。标题和时间只能帮助显示旧消息。

[任务摘要](../desktop/main/work/reads.ts)区分执行状态、派发状态和交付。未确认的派发用原请求核对。`WORK_NEEDS_INPUT` 和 `WORK_PROGRESS` 在首轮和返工都只生成执行记录，分别表示缺少输入和仅汇报进度。阻塞问题重复提交同一答案可读回原记录。`pending_resume` 表示仍在等待续跑，写入同一会话的续跑回执后才设置 `resumedTaskId`。Being 审核先记录发送回执，再用 `delivery.review-start` 核对场景、交付和计划版本，记录接手时间。验收单独校验。

[会话纳入跟踪](../desktop/main/work/routes/sessions.ts)通过 `POST /api/work/sessions/:id/track` 核对末轮身份，在同一事务内创建任务并只绑定该轮的本地交付。内置执行器尚在收集末轮结果时保留进行中状态。只有导入历史、没有可核对的本地交付时，任务保留为待办。派发时把已验收的前置交付 ID、交付版本和计划版本写入启动记录，交付详情的 `input` 行指向原版，可用 `delivery.get` 分页读取原文和文件。旧记录缺少引用时不推算。目标与 `goal.get` 共用 `criterionEvidence` 的计算规则，按标准原文匹配审核记录，再核对任务验收、计划、目标版本和前置变化。匹配不触发结项。

[目标表单](../desktop/renderer/work/goals/goal-editor.tsx)是[任务编排](../desktop/renderer/work/plan/editor.tsx)的唯一入口。「完成编排」只更新目标草稿。保存带编排的目标时，桌面端通过 `POST /api/work/items/plan` 提交目标字段和[改动的步骤](../desktop/shared/work/plan.ts)。[主进程](../desktop/main/work/routes/plan.ts)复用目标写入逻辑，核对目标版本、项目、归属、任务更新时间和可编辑状态，在最终依赖图上检查循环。任一步失败，目标和步骤一起回滚。派发前先等已进入写入队列的修改完成，再检查任务是否变化。

[任务执行设置](../desktop/renderer/work/tasks/task-run-settings.tsx)管理单项规则和通知。[项目设置](../desktop/renderer/work/projects/automation.tsx)只修改当前项目的默认值。[执行器连接](../desktop/renderer/work/sessions/agent-settings.tsx)管理连接与权限。编排通过执行器描述选择分工，保留原任务的工作区、通知和同一执行器的模型。模板只复制内容、分工和依赖，生成新 ID，默认手动启动、人工验收。对话方案卡只在消息内编辑。[方案草稿](../desktop/renderer/shared/models/work-plan-draft.ts)在首次交互后由当前聊天实例按房间、消息和方案块暂存。消息滚出窗口后仍保留编辑和提交状态，历史版本变化时清空。

任务的 `notifyBeing` 默认开启，只有显式 `false` 关闭完成通知。创建、修改和编排保存共用字段校验。派发和续跑按轮次确定是否发送，外部执行器将决定写入待收集记录，内置执行器通过 Portal 接收 `defer_callback`（包括续跑和重试，需配套构建 Portal）。独立的审核请求和阻塞答复不受影响。[任务快照](../desktop/main/work/queries/snapshot.ts)按最近一轮的结果 ID 读取[回执状态](../desktop/main/work/queries/results.ts)，和成果详情共用判定，不受分页或后续设置修改影响。

在[任务小窗](../desktop/renderer/chat/components/work-task-preview.tsx)点“继续讨论”会把任务引用和补充内容追加到当前草稿，保留已有附件，等用户发送。开工前用 `task.ask` 提问时省略 `blocking`，收到答复后再调用 `run.start`。已有执行需要等待用户决定时，在本轮执行所属的对话中使用 `blocking: true`，答复后通过原会话继续。`run.send` 复用原执行的对话。客户端用当前对话核对阻塞问题的答复，向 Pi 转发时去掉 `scene_id`。

在「设置 → Portal → 本机配置」变更默认工作目录。[主进程](../desktop/main/app/settings.ts)识别客户端生成的配置与外部配置。前者可编辑，后者保留原文件管理方式。选择不同目录后提示「仅更改目录」「迁移内容」或取消。手动输入路径在保存时询问。选择迁移会在保存时[复制原目录内容](../desktop/main/portal/workspace.ts)到空目录，包含隐藏文件，不跟随符号链接。保存时暂停派发，收集刚结束的任务，复制前停止旧进程。核验副本、新进程和目标路径后，提交连接配置并[更新当前 Being 的任务路径](../desktop/main/work/migration.ts)。旧版单独指定过目录的事项保留原绑定。保留原件，原执行器会话、项目和工作树沿用原路径。启动失败时还原之前的配置，内容完全一致的副本可重试。选择和取消不会启动迁移。切换 Being 时按账户恢复已保存的目录。目录归属参考 [DeepSeek Harness 的会话工作目录](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/session/working-directory/README.zh.md)。

事项跟随 Portal 的实际工作目录，排队任务首次派发时使用当时的默认目录。旧版的独立目录设置不再影响新任务和会话。[历史根目录记录](../desktop/main/work/workspaces.ts)仅用于识别同一 Being 的托管执行路径。已执行任务沿用原目录，执行器历史缺失时从本机成果记录恢复。

独立事项、无目录项目和独立会话由[主进程](../desktop/main/work/projects.ts)在设置的工作区下创建 `Work/<Being 标识摘要>/<任务、项目或会话 ID>`。首次派发按[目录设置](../desktop/shared/work/domain.ts)选择项目目录、Git 工作树或任务工作目录。已运行的独立任务归入项目后沿用原目录。仅用于归类的项目可在任务里选择「任务工作目录」或传 `useWorkDirectory: true`。续聊沿用原执行目录，兼容旧版 `work-projects/execution`。相对交付路径按该轮执行目录解析，预览中的相对链接按[当前文档目录](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/renderer/src/components/editor/markdown/link-routing/markdown-preview-links.ts)解析。消息、成果和历史里的归档报告按同一版交付清单查找关联文件，历史快照留在客户端数据目录 `work-projects/deliveries`。聊天中的 [Work 成果文件链接](../desktop/shared/work/location.ts)仅在点击时按当前 Being、成果 ID 和文件序号读取对应的归档快照，预览不改变验收或已读状态。文件链接和预览面板共用[独立的 React 上下文](../desktop/renderer/shared/components/local-file-context.ts)，组件热更新后仍能打开文件。[本地预览](../desktop/renderer/preview/lib/local-archive.ts)只读取 DOCX 的正文或 ZIP 的文件清单，不向磁盘解压。

[交付归档](../desktop/main/work/deliveries.ts)支持逐行列出的工作区相对路径。[待你处理](../desktop/renderer/work/components/attention.tsx)按交付版本列出归档文件，执行说明可展开查看。纯文本交付直接展示正文。[当前交付](../desktop/renderer/shared/components/work-artifact-file.tsx)保留清单中的原件路径 `source` 和快照路径 `path`。预览和定位文件优先用原件，只有文件检查明确返回缺失且用户确认后才改用快照。历史交付、对比和另存版本始终用快照。待验收页与任务小窗只从清单打开文件，执行说明中的路径不作为交付依据。

[结果收集](../desktop/main/work/runs/collection.ts)先确定本轮声明的文件，再逐件归档。明确声明的文件缺失或无法归档时，保留执行记录并提示补交，暂不生成可验收版本。待验收时补件产生新结果 ID 和版本，旧分项判定留在原版。验收后新增的任务资料不改变已验收清单。自动审核和下游派发均引用对应版本的归档路径，子目录中的资源另标工作目录内的相对路径。

“要求修改”在交付所属的执行会话里[起草返工意见](../desktop/renderer/work/models/rework-context.ts)。有退回的分项时带上核对依据，否则填写修改意见后才能发送。草稿优先列出交付文件的原路径。未归档时可从回执中提取本地路径，当前版本没有位置时还会查找同一执行会话已加载的历史交付。路径只提供线索，续聊沿用原工作目录和权限。

[执行回执](../desktop/main/work/execution.ts)中的 `done` 表示本轮执行结束。按返工草稿执行时，文件交付要提供本轮新增或内容有变化的文件链接。纯文本或工作区外的成果要附上内容或修改说明，并在末行写 `WORK_DELIVERED`。需要用户补充时末行写 `WORK_NEEDS_INPUT`。客户端也兼容旧回执中明确要求补充信息或声明未修改文件的中英文表述。等待补充的轮次只记执行历史，保留上一版交付和分项结论，暂停复核。用户在阻塞提示中提交答复后继续原会话。

[事项页面](../desktop/renderer/work/page.tsx)组合侧栏、任务和预览。[保存视图](../desktop/renderer/work/models/saved-views.ts)按 Being 隔离筛选条件和编辑草稿。[任务面板](../desktop/renderer/work/tasks/task-panel.tsx)负责列表、[编辑器](../desktop/renderer/work/tasks/task-editor.tsx)与[详情](../desktop/renderer/work/tasks/task-detail.tsx)之间的切换。详情组合[执行组](../desktop/renderer/work/tasks/task-execution.tsx)、[运行设置](../desktop/renderer/work/tasks/task-run-settings.tsx)、[复核](../desktop/renderer/work/tasks/task-review.tsx)和[交付验收](../desktop/renderer/work/tasks/task-delivery.tsx)。[检查点](../desktop/renderer/work/tasks/task-checkpoints.tsx)按任务匹配最近的执行轮次。

1. [自动执行面板](../desktop/renderer/work/projects/automation.tsx)从[事项模型](../desktop/renderer/work/models/work.ts)读取尚未提交的字段，其余值来自当前任务。单独保存前置关系时，保留未提交的指令和触发条件。
2. [事项路由](../desktop/main/work/routes/items.ts)处理请求。[执行规则](../desktop/main/work/runs/lifecycle.ts)检查当前前置交付和任务状态。[派发](../desktop/main/work/runs/dispatch.ts)和[自动执行](../desktop/main/work/runs/automation.ts)在真正启动时复查条件。等待期间前置任务被重开，队列中其他满足条件的任务仍能开工。
3. [共享规则](../desktop/shared/work/domain.ts)计算待验收和阻塞状态。预览只读，确认验收要对应用户看到的交付物和计划版本。旧轮次的审核结果不能关闭重开的任务。

Being 的电脑操作权限是执行上限，只有「每次询问」和「完全访问」。[执行器注册表](../desktop/main/agent-bridge/registry.ts)保存本机的独立选择，默认跟随 Being。适配器声明支持的选项，在新建、续跑、重试提交前读取并转换，页面不能指定原生命令或越过执行开关。外部执行器无法逐条审批时，「每次询问」下仅允许同步和查看。内置 Pi 由 Portal 在调用工具前应用本机限制。等待中的审批仍需明确处理。

[Codex](../desktop/main/agent-bridge/codex-policy.ts) 在完全访问时使用 `never` 和 `danger-full-access`。按需询问使用只读沙箱和人工审批，帮我批准使用工作区写入和 Codex 原生自动审核。主进程核对 `thread/start` 或 `thread/resume` 回执，在 `turn/start` 重申策略。策略不匹配或准备后设置发生变化时不提交。DeepSeek 每轮由主进程同步权限预设。Antigravity 按需询问时只接受单次授权。协调者不代批。

[会话传输](../desktop/shared/work/transport.ts)按执行器声明的 `attachments` 和 `steerAttachments` 区分首发、续发和运行中追加。Codex、DeepSeek 和内置 Pi 保留原生请求。使用通用通道的 CLI 通过 `POST /api/subagent/attachments` 上传二进制文件，查询参数带 `executor`。[主进程](../desktop/main/work/agent-uploads.ts)将单次回执绑定到 Being、来源对话和执行器，15 分钟后过期。适配器在 `start` 或 `send` 返回前用[共用文件处理](../desktop/main/agent-bridge/attachments.ts)把附件复制到该轮工作目录，向 CLI 提供相对路径。Antigravity 按 ACP 握手结果发送图片块。重试前按文件大小和 SHA-256 校验原轮次的副本，缺失或内容变更时返回 409。历史展示用户原文和附件。

执行器适配器按轮次回执判定结果。Codex 和 DeepSeek 的轮次错误、旧版 Gemini 的错误事件优先于成功标志。内置 Pi 使用 Portal 记录的状态。[Antigravity ACP](../desktop/main/agent-bridge/antigravity-acp.ts) 会把部分 403 作为独立警告发送并以 `end_turn` 结束。适配器在本轮结束、读取旧会话和回放原生历史时识别末尾的拒绝访问提示，将其作为失败原因。普通答复和工具输出中提到的 403 不影响状态。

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

[DEV feedback](../desktop/renderer/home/components/feedback-dialog.tsx) opens in a dialog from the desktop menu or a message. Choosing feedback from the plus or slash menu in the main chat inserts the `/feed` command label and preserves existing notes. Sent and historical messages show the same icon, label and user notes. For signed-in users, the command and optional notes go through the regular chat queue and history. Removing `/feed` from a queued message also removes its feedback instructions. Other feedback entry points cannot replace an active inline draft. With no notes, the command explicitly asks Being to draft feedback about the most recent client issue without a follow-up question. The [feedback protocol](../desktop/shared/chat/feedback.ts) expects a single JSON object `{"type":"being.feedback","version":1,"category":"bug","description":"Report text"}`. Categories are `bug`, `feature_request` and `other`. The description can be empty. The command includes a fixed response format for Hearts that ignore `scene_meta.guide`. Local messages, the queue and history hide this suffix. Only a complete, validated JSON reply to the current request automatically opens the form in the corresponding Being row and fills the description and category. Selection, queueing, partial replies, plain text and invalid JSON trigger neither automatic opening, screenshot capture nor email lookup. Drafting, editing and submission status share a single Being message bubble. The editor scrolls with the conversation. The description grows with its content and controls wrap in narrow windows. After dismissal or a reload on another DEV client, a structured reply restores a draft card. Legacy plain text also requires the matching command in the same scene. Editing it opens the inline form without sending another chat message. History restores only the original draft. Local edits and attachments are not synced. Viewing history alone triggers neither screenshot capture nor email lookup. The drafting request excludes form fields, screenshots, files, logs and pending chat attachments. For signed-in users, [main](../desktop/main/app/diagnostics.ts) captures the visible Being window with the menu and form hidden on first capture. Inline retakes hide local edits and images without unmounting the editor. The PNG is attached by default and stays in memory until submission. Users can zoom, retake or remove it. Up to five additional images can be selected independently of the screenshot and log. Capture failure leaves manual entry and image selection available. The dialog requests the verified address via `GET /v1/me/recovery-email`. Contact email is required and editable for this submission only. An unavailable or unbound address leaves the field blank. A delayed response preserves edits, including an intentional clear. The editable excerpt uses up to 2,000 characters from the selection or message. [Submission](../desktop/renderer/home/services/feedback.ts) starts only after confirmation. Images and logs are optional. On submission, the authenticated local route `GET beings://desktop/feedback/log-archive` uses the same snapshot and ZIP redaction as Collect logs, including client, Portal, rotated and installer logs. The upload is `Being-logs.zip` (`kind=log`, `application/zip`). The temporary archive is removed when the stream closes. No file is saved to Downloads. Collection failures preserve the form for retry or submission without logs. [Main](../desktop/main/home/feedback.ts) keeps signed storage URLs private and revokes grants on Home context changes. Retries reuse completed upload parts. Chat cards wait for the persisted reply sequence before submission. A digest of the [card identity](../desktop/renderer/shared/services/feedback-status.ts) derived from the account, Being (or history scope), history epoch, scene and reply sequence supplies the same `Idempotency-Key` across edits and reloads. Creation, replay and a ticket POST returning `409 idempotency_conflict` record a local submitted flag and replace the form with a non-interactive status. Upload conflicts and other failures leave the form available. No receipts are fetched or displayed. Home only supports lookup by `feedback_id`. A fresh installation recognizes an existing submission on a matching keyed POST. Older random keys cannot be recovered. The [routes](../desktop/shared/home/feedback.ts) are enabled only in desktop DEV Home builds.

Web and Desktop share the [activity indicator](../desktop/renderer/shared/components/chat-activity.tsx) and [profile avatar](../desktop/renderer/app/components/being-orb.tsx). With reasoning visible, the butterfly appears beside the live timer. With reasoning hidden, the same SVG appears in the waiting bubble until the first visible reply. The transparent avatar follows the pointer at rest, loops during processing and settles in place. Its centered hover target extends 10% beyond each edge. Both respect reduced motion.

[Desktop and Web display names](../desktop/renderer/shared/lib/being-name.ts) prefer the Heart status name, including `Being`. Home-only sessions fall back to the Home profile. Direct connections prefer the chat status name, then the Town nickname, then a verified Home profile name. Both fall back to the Being ID. A profile rename updates the Web UI without reloading the chat frame or changing scene and history keys.

[Home account refresh](../desktop/main/home/service.ts) verifies the account, eligibility and Heart binding on sign-in, focus and reconnection. It does not poll computers, browsers or operations. A temporary failure keeps only previously verified access for the same session. Desktop and Web keep the first background account sync failure silent, show a gray notice on the second consecutive failure and switch to yellow after 60 seconds from the first failure. Recovery clears the notice. Both [retry](../desktop/renderer/shared/components/home-access.tsx) while focused and online, backing off from 5 to 60 seconds. An unverified session cannot enter chat. Suspension, identity changes and expired credentials revoke prior access. The computer panel and cloud data controls request resource state separately through `refreshComputer()`. A failed poll leaves account access intact. Writes and viewer tickets require fresh authorization.

[Cloud data management](../desktop/renderer/home/components/cloud-data.tsx) uses Home's allowed actions and impact previews. [Web](../web/cloud-data.ts) shares this view, checks the account, Being profile and preview revision before submitting through the configured Home session, and keeps receipts per Home, account and profile in the current tab. On Desktop, workspace deletion is permanent. Removing a recent entry only changes local history. The computer menu can reset cloud Chrome independently. The success notice disappears after 2.5 seconds. Scheduled cleanup remains visible until the computer reports a change. [Main](../desktop/main/home/privacy.ts) checks the active session, scopes and revision before submitting [allowed requests](../desktop/shared/home/privacy.ts). It saves the accepted task receipt per profile without retaining the password. If local storage fails, the client forwards the original 202, Location and body, keeps the receipt in the active session and shows a warning. Refresh retries only the local write for the latest receipt. Computer tasks use the operations endpoint, while file system tasks match the operation ID in the Home lifecycle. Run `node tests/home/privacy-electron.mjs` with the isolated Home fixture. Use only disposable accounts for live deletion tests.

Desktop and Web read `GET /v1/me` to distinguish an unprovisioned computer from a closed one. For a matching account and Being, `unprovisioned` allows first launch when `computer_enabled` is true, the file system is enabled and storage is ready. Only clicking **Create and start** sends `POST /v1/me/computer/ensure` with an idempotency key. Refresh follows Home's lifecycle until the instance exists. Closed resources require explicit reopening through cloud data management.

[Desktop IPC contracts](../desktop/shared/host/ipc.ts) connect [main handlers](../desktop/main/app/ipc.ts) and [preload calls](../desktop/preload/ipc.ts). Requests reuse `DesktopAPI` signatures unless preload converts the payload, such as a file to a path. Main checks the sender, origin and business inputs. Preload exposes named methods and strips Electron events from [notifications](../desktop/main/app/events.ts). The caller owns the unsubscribe function. Main skips destroyed or detached frames and resumes notifications on the next live frame. If the launching terminal disconnects, [console output](../desktop/main/app/console-output.ts) logs write errors `EIO` and `EPIPE` once per stream. [Home routes](../desktop/shared/home/api.ts) define the method, path and accepted JSON fields for both the client and [request dispatch](../desktop/main/home/network.ts). DevTools shows the Home query, request body and original response. Preload translates conflicts for the UI. Desktop and Web share [scene directory validation](../desktop/shared/chat/scenes.ts) while each keeps its storage and legacy ID rules. Forge and the plugin host read the same [list of bundled plugins](../desktop/main/plugins/bundled.ts).

On macOS, the [native window module](../desktop/main/app/macos-window.m) centers the system buttons in the navigation rail and preserves their original hit areas. The layout is reapplied on resize and after leaving fullscreen. The [main window](../desktop/main/app/window.ts) reports native fullscreen changes and resends its state after each page load. The [shell](../desktop/renderer/main.tsx) toggles `html[data-fullscreen]` to give the outer workspace square corners, an opaque background and no outline. Inner panels keep their own radii. See the [window lifecycle test](../tests/app/client-lifecycle.mjs).

The [main process](../desktop/main/app/confirmation.ts) queues confirmations per window. The [shell](../desktop/renderer/app/components/desktop-confirmation.tsx) can answer only the current request ID. Closing a plugin session withdraws its own request. Hiding or reloading the main window and quitting the app release all pending confirmations, including those holding the installation queue. In-page actions reuse the [dialog](../desktop/renderer/shared/components/confirmation-dialog.tsx) and check the current account and session before writing.

Start at [bootstrap](../desktop/main/app/bootstrap.ts) to see which services handle [local protocol requests](../desktop/main/app/protocol.ts). For a model change, follow the [shared renderer service](../desktop/renderer/shared/services/being-model.ts) and [shared protocol](../desktop/shared/llm.ts) and verify the original method, response status and body in [Electron Network tests](../tests/app/being-model-network-electron.mjs). Keep credentials in the main process. [Web deployment](../web/README.md) uses a separate [server](../web/server.mjs) and [proxy](../web/proxy.mjs).

The main process owns [local Town credentials](../desktop/main/town/credentials.ts). Desktop and Web share the [Town client](../desktop/shared/town/client.ts). Each [chat session](../desktop/renderer/chat/hooks/use-chat-session.ts) creates the scene coordinator and supplies its stream factory. The session releases both the runtime and the bridge on unmount.

Shared contracts live under [chat](../desktop/shared/chat), [town](../desktop/shared/town), [work](../desktop/shared/work), [plugins](../desktop/shared/plugins), [home](../desktop/shared/home), [files](../desktop/shared/files) and [subagent](../desktop/shared/subagent). The [desktop API](../desktop/shared/types.ts) composes feature protocols and [host capabilities](../desktop/shared/host). Feature protocols stay independent of the assembled API and IPC map.

The [pairing dialog](../desktop/renderer/town/models/pairing.ts) releases its credentials before refreshing the page. Town and Connectors share the [installation state](../desktop/renderer/town/models/tool-library.ts). Switching identities invalidates pending reads and discards installation tickets. The [DSH protocol](../desktop/shared/plugins/dsh.ts) defines host messages and configuration snapshots. [Local services](../desktop/main/plugins/dsh/local-services.ts) validate external inputs before committing changes.

The renderer shares [activity views](../desktop/renderer/shared/components/chat-activity.tsx) and [attachment actions](../desktop/renderer/shared/components/attachment-download.tsx). The app shell composes [model settings](../desktop/renderer/app/components/model-settings.tsx). The [desktop](../desktop/renderer/app/styles.scss) and [Web](../web/styles.scss) style entries each load the shared styles they use. The [Web shell](../web/page.tsx) checks the sender, origin and current frame revision before acting on a message.

[Settings navigation](../desktop/renderer/app/components/settings.tsx) switches between sections. The [connector catalog](../desktop/renderer/connectors/hooks/use-connector-catalog.ts) and [tool toggles](../desktop/renderer/connectors/hooks/use-connector-tools.ts) share a [connector session](../desktop/renderer/connectors/runtime/connector-session.ts) that tracks pending authorizations across detail views.

Desktop and Web list Feishu Bot separately from personal Feishu Kits. Only the bot resource determines its connection status. Both clients share the [bot protocol](../desktop/shared/home/feishu.ts) and [detail view](../desktop/renderer/connectors/components/feishu-detail.tsx). Desktop uses `beings://desktop/v1/me/feishu-bot`. [Web](../web/feishu.ts) calls `/v1/me/feishu-bot` on the configured Home and checks the account and Being before writes. For app creation, Desktop hides the settings dialog while keeping the detail mounted behind the built-in browser. Web reserves a new tab during the click. Both use the validated verification URL. Home completes binding in the background. Clients poll pending approval and read startup status. They offer manual credentials on `expired`, `check_app`, or a fresh `pending` response after five minutes. Disabling preserves the binding. Disconnecting sends `unlink`. Kit tool controls are scoped to the bot channel and its `feishu_app_bot.*` actions. Verification requires the current app and challenge receipt. The gateway must enforce group sender and data access rules.

Chat keeps the user’s text in `message` for turns without inline images and routes the room through `scene_id`. The client sends a string in `scene_meta.guide`, announced as upcoming in the [Heart release notes](https://beings.town/changelog/1J9SutONGHoX6hHzGICkR). Older servers may ignore it. Each room [tracks accepted guides](../desktop/shared/chat/guide.ts). Unchanged guides are omitted. The next ordinary turn restores the desktop guide or clears the Web or Home guide. Web and Home also send an explicit empty guide on the first ordinary turn after reload. Attachments and Work use `scene_meta.client_ref`. When both are present, the attachment keeps that field and the Work reference stays inline in `guide` so history can resolve it even after paged context expires. Readers still support historical message envelopes.

The desktop budget includes the Portal instructions and original file paths. If the guide exceeds 900 UTF-16 units or 3,400 bytes as a JSON string, the client pages the context and keeps the latest 32 entries [in memory](../desktop/main/chat/scene-guide.ts). The same account, Being and room can read them through Portal using `portal_client` with `scene.context` and `next_id` for subsequent pages. Disconnecting clears these references. Web and Home preserve the draft and ask the user to shorten oversized context.

Desktop and Web send PNG, JPEG, GIF and WebP images directly to Heart through [chat content blocks](../desktop/shared/chat/content.ts). The `content` array starts with an optional text block and contains one image block per selection, in order, with `media_type` and raw Base64 `data`. Images bypass file registration, upload and parsing. Home retains `message` and `attachments`. The client limits each JSON request containing inline files to 128 MiB. It estimates the total Base64 size at selection and checks the encoded request before sending.

Desktop queues the original image bytes and encodes them at dispatch. Desktop and Web use `img_` plus a UUID for `scene_meta.client_ref` and match receipts by room and reference. When desktop users include documents, only the documents use the gateway. The single Heart request includes their guide and uses the gateway’s `msg_` reference when available. The outbox uses a `doc_` reference when no gateway message exists. Already uploaded files finish their original transaction.

When older Heart versions return only the caption, the client can associate a new history row with a single pending photo in the same room. The nonempty caption must match and the timestamps must be within two minutes. An explicit `client_ref` takes precedence over caption matching. When the reference arrives on a later page, [history sync](../desktop/renderer/chat/history/sync.ts) corrects both the visible messages and IndexedDB, preserving the plain text row.

The [outbox](../desktop/renderer/chat/runtime/outbox.ts) persists a draft before opening the queue editor. Even an empty draft pauses delivery across reloads, restarts and room changes. On `pagehide`, a tab uses `sessionStorage` to retain edits still waiting for IndexedDB. Recovery applies them only to the same paused revision in the same account and room. Saving queues the revision, Escape restores the original and cancelling removes the row. The [queue store](../desktop/renderer/chat/runtime/queue.ts) checks each revision and updates the row in one IndexedDB transaction. Only the tab that commits the sending state submits the request.

The client stores preview Blobs locally by history scope, epoch, room and reference. If a preview write fails after admission, desktop shows a warning and retains the bytes in the outbox. On restart it retries only the local write. Legacy image rows without a reference keep their caption and an image placeholder. Search, recent questions and work source lookup read only the text.

For other desktop files the [main process](../desktop/main/chat/downloads.ts) records the original, account, Being and room at selection. It saves this binding locally once the message is queued and verifies the checksum before dispatch, including after a restart. Only successful uploads enter a gateway message. If upload reservation returns `415 UNSUPPORTED_TYPE`, an upload fails, the gateway cannot create the message or register parse jobs, or parsing fails or returns incomplete results, Heart still receives verified local paths in `scene_meta.guide`. The client polls registered jobs without a deadline, resumes them after reload and lets the user cancel. Successful parses include the extracted content. If a gateway record cannot be read while resuming a pending message or manually retrying a rejected one, Desktop sends the verified paths with the original message reference. Once Heart accepts the message, Desktop can restore its card from the existing view or queued upload records across a reload even when the gateway cannot save delivery status. File and audio cards omit the parse error indicator when the original is available and verified. Document positions follow selection order in one request. Uncaptioned documents use a filename summary as the message. Image-only turns keep their image blocks. For documents without a gateway card, local previews retain filenames and omit document contents and paths.

Some Hearts ignore `scene_meta.guide` or omit `client_ref` from history. For verified document originals, main appends [the paths and attachment reference](../desktop/shared/chat/guide.ts) to the same message or image caption. Successful parses still travel in the guide or its pages. The paths let a Being that cannot see the guide read the originals. When reading user history, the client recovers a missing reference from the note and strips it before caching, displaying or returning the text to plugins. A path in history cannot authorize file access.

Paths may include the local username and folder names. Heart history retains the note and older clients may display it. The gateway and object storage never receive these paths. Changed or unverified files omit the path. When both sources are unavailable the position is marked `null`. Within the guide, paths stay inline unless the list itself needs paging, in which case it precedes the parse. Editing originals requires an explicit user request and local write access. A rejected chat request displays its HTTP status and offers manual retry. Uncertain sends wait for a history match by room, reference and submitted text without automatic replay. Run `node tests/attachments/attachment-fallback-electron.mjs` to check file-only sends and reloads.

[Composer drafts](../desktop/renderer/chat/runtime/composer-draft.ts) include attachments. The composer, pending attachments and send destination switch scenes together while history reads advance the shared cursor in order. Attachments and the outbox share an account scope. The [stream coordinator](../desktop/renderer/chat/runtime/stream.ts) owns [turn state](../desktop/renderer/chat/runtime/stream-turn.ts) per scene. After [submission](../desktop/renderer/chat/runtime/send.ts), only the current [SSE or replay reader](../desktop/renderer/chat/runtime/stream-reader.ts) can advance the cursor. A [pending reply](../desktop/renderer/chat/runtime/reply-wait.ts) can outlive the connection. The [stop action](../desktop/renderer/chat/runtime/stop.ts) cancels the current turn.

Following the [DeepSeek Harness stream handler](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/api/session-controller/src/client/sessions/assistant-stream.ts), Town tracks submission order per session so a late acknowledgement cannot overwrite a newer accepted message. A follow-up accepted with HTTP 202 continues on the existing stream. A replacement stream ends the previous wait and preserves the progress recorded for that turn.

The client routes events by `scene_id` and reads SSE until the connection closes. A `message_stop` ends one segment. HTTP 202 queues a message on a shared stream. The previous input’s EOF alone cannot settle that message.

When an HTTP 200 stream closes without a final reply, the client checks `/api/stream/active`. A matching `stream_id` with `finished:false` resumes replay at the last cursor. HTTP 204, `finished:true` or a different stream ID triggers a fresh history read. Once the question has a history sequence number, the client looks for the first final reply, interruption or supersession before the next question in the same scene. An empty result after a complete read releases the queue and shows a warning. Failed or incomplete checks keep the bounded wait. The client never automatically resends the accepted message. Completed tool actions remain in effect.

[ChatFlow](../desktop/renderer/chat/components/chat-flow.tsx) shares a history window between visible rows and the turn index. Restoring cached or fetched history preserves recorded events without adding a divider at the end of the page. The shell supplies callbacks for clipboard actions and opens the [standalone examples](../desktop/renderer/chat/ui-examples-main.tsx) at `beings://chat/ui-examples.html` on demand. Web loads `conversation.html` and supplies its own inline examples component. Only [isolated tests](../tests/support/standalone-chat.mjs) build the legacy chat document.

When Chat is visible on desktop, clicking the Chat icon in the left rail expands the current conversation to fill the workspace. It preserves the history scope and draft, and prompts before leaving an edited Work view. When Chat is hidden, the first click opens the main conversation alongside the current page. If the built-in browser occupies the right pane, Chat replaces the left page and keeps the browser open. A second click closes the browser. The avatar still returns to the main conversation.

When Chat expands from a split with Work, the [workspace](../desktop/renderer/app/styles/_workspace.scss) lays out messages at their final width while the composer follows the visible pane. When Work hides Chat, the [virtual list](../desktop/renderer/chat/components/messages.tsx) ignores zero-size measurements and keeps the current rows mounted with their measured heights. Chat reuses the previous top inset and composer height when it reopens.

Being info uses a [native modal](../desktop/renderer/shared/components/dialog.tsx) centered in the window. The shell hides the native browser view until the modal closes. Run `pnpm run build:chat` followed by `node tests/work/work-electron.mjs --workspace-chat` to check pane transitions, draft retention and the modal.

Short messages size to their content in the default Bubbles layout. The desktop shell binds the selected layout directly to the chat container and Work sessions so visible messages reflow immediately. Web saves its own preference and sends the optional `layout` field with `beings:reading` to the chat frame. [Flow](../desktop/renderer/chat/styles/_flow-layout.scss) gives replies the available transcript width and keeps the composer at its original width. A proactive message shares one outer bubble across its text blocks, with vertical spacing around inline file cards. Task documents and result previews keep their own layouts. Run `pnpm run build:chat` followed by `node tests/work/work-electron.mjs --message-layout` to check switching and persistence.

[Row spacing](../desktop/renderer/chat/styles/desktop-messages/_viewport.scss) belongs to the bottom of the preceding row. This keeps the first buffered row at the same height when an earlier message mounts. Following [Orca’s virtual list](https://github.com/stablyai/orca/blob/8764091be43f4747e8c67532a2e128d329e51476/src/renderer/src/components/native-chat/viewport/virtualization/use-native-chat-transcript-window.ts) and [DeepSeek Harness’s scroll controller](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/ui-chat/src/client/chat/use-chat-scroll.ts), the transcript mounts the tail rows directly on its first non-empty render, pre-hydrates archived cached pages and stored tool runs before revealing them, withholds leading unsequenced gateway attachments until Heart history reaches them or is exhausted, renders chat images, generation cards, file cards, audio cards and delivered files inside deterministic fixed-size frames, and reuses loaded attachment cards, recent image previews, settled generation snapshots and audio transcripts across virtual remounts. Initial alignment releases temporary measurement rows. Once the reader leaves the live tail, the list keeps already mounted neighbours up to 18 rows on each side within a 40-row budget, giving visible content priority. The 5,000 px lead only affects data loading. The reading cache counts up to 60 messages, keeping at least 18 behind the reader and prefetching about 32 ahead. It tracks the first message by ID so prepending history or restoring tool rows does not reverse prefetch direction. Even a one-pixel upward scroll releases bottom follow. Only downward movement into the last two pixels or an explicit jump to the latest message resumes it. The loading indicator stays at the top of the transcript. The virtualizer retains the current message during reflow, treats media cards as atomic reading anchors, skips settled rows and turn-index work on streamed deltas, and preserves concurrent scroll input when a page enters or leaves the list. When the preview drawer opens or closes, the chat keeps the clicked link or file at the same vertical position until the reader scrolls. The temporary scroll limit during drawer measurement does not count as user input. Run `node tests/app/workspace-motion.mjs` to verify this in a narrow window. Changing layout clears old heights. When several conversations share a sequence, each direction scans nearby gaps together to find missing rows. Run `node tests/chat/chat-history-window.mjs` and `node tests/chat/chat-payload-memory.mjs` to check reading position, image remount stability, idle scroll writes after tool restoration and paging across interleaved conversations. Run `node tests/chat/chat-scroll.mjs` to check small upward gestures during streaming.

[Intelligent UI and Work plans](../desktop/renderer/chat/styles/intelligent-ui/_artifact.scss) take their width from the message row, with actions wrapping when space runs out. Container queries prevent a form heading from sizing its parent bubble. When changing reply wrappers, check [streaming forms](../tests/intelligent-ui/intelligent-ui-chat.mjs), [proactive images and audio](../tests/attachments/chat-media-layout.mjs), [Work cards](../tests/chat/work-card-flow.mjs) and [Web history](../tests/web-styles.mjs).

Intelligent UI shows available content as it streams. A completed reply offers Add to draft unless it already has a visible follow-up action. Expanding a different interface or viewing its source keeps the current draft target. The composer [summarizes the selected snapshot](../desktop/renderer/chat/models/composer-ui-target.ts) with up to three visible values, prioritizing changes from the defaults. The component tree stays local. A follow-up includes only the selected surface ID, revision, title and current values. Removing the reference preserves the draft. Continuing from examples on desktop and Web also preserves existing text. Only an explicit send submits the message.

On first open, the desktop [storage migration](../desktop/renderer/chat/history/migrate.ts) reads the former `beings://chat` origin through a temporary hidden frame. It copies only missing records in batches, preserves account and scene scopes, and starts chat after the final commit. A retry keeps the original data intact. Run `node tests/chat/desktop-history-migration.mjs` against a packaged build to verify offline history and restart.

The [history cache](../desktop/renderer/chat/history/history-cache.ts) keeps the full Home or linked Loom scope. Development scopes (`home:dev:` and `loom:dev:`) have separate messages, cursors, image previews and epochs from production. Development never falls back to a production account database. Before recovering an unmarked account database, verify its environment, account, Being and epoch. Add only missing rows and retain the destination cursor. When a local page has several gaps and the first remote row after its oldest entry is already beyond the page, backward pagination can show the entire page. Forward reads reuse verified gaps only within the same scan. Run `node tests/chat/history-cache.mjs` to verify isolation, reopening and gap recovery.

Offer legacy chat import only when the current account cache lacks a message sequence from the same epoch. After ownership confirmation, report inserted and skipped counts from the committed transaction. If sync filled the gaps in the meantime, tell the user no import was needed.

The [transcript](../desktop/renderer/chat/runtime/transcript.ts) applies live, replayed and restored messages. [Stream activity](../desktop/renderer/chat/runtime/stream-activity.ts) publishes reasoning and progress. The [scheduler](../desktop/renderer/chat/runtime/scheduler.ts) releases listeners and timers when the session ends. The chat component and the [background reader](../desktop/main/chat/client-context.ts) for `@context` and `@scenes` use the same [cache scope](../desktop/shared/chat/history.ts) to isolate linked accounts on a shared endpoint.

When a tool reports an error flag, the activity view highlights its icon and name in amber. The call still counts toward the total. Expand it to read the original result.

The [session](../desktop/renderer/chat/history/transcript-memory.ts) owns pagination, body and activity restoration, subscriptions and eviction. React reports visible IDs and follow mode. The coordinator uses the selected room’s shared reply preference and discards an older page if search has moved its starting point. [Pagination](../desktop/renderer/chat/history/pagination.ts) checks sequence coverage before filtering by scene, repairs missing intervals without advancing the sync cursor and drops superseded reads.

[History sync](../desktop/renderer/chat/history/sync.ts) fills holes at or below the cached cursor from the latest page on older servers. If the incremental request fails, the recovered rows and the cursor survive. A change in `history_epoch` retires completed streams and clears form selections and one-time edit requests across scenes. Live replies, queued messages and text drafts survive. Form and message block storage keys include the epoch when supplied.

Live replies, replay, history and search share the [Being reply rules](../desktop/renderer/chat/models/being-reply.ts). When a reply begins with a closed `<thinking>` block followed by an answer on a new line, the UI shows only the answer. User input and stored history stay intact.

The [composer queue](../desktop/renderer/chat/components/composer-queue.tsx) owns editing and focus. While documents are queued, uploading or parsing, Desktop shows their names, types and sizes above the caption, with progress and cancellation below. File-only sends omit the redundant text summary. Documents and captions already visible in the queue skip the entrance animation when they join the transcript. Desktop mounts and positions the [queued message preview](../desktop/renderer/chat/components/composer-queue-content.tsx) inside the chat panel. The preview preserves line breaks and scrolls internally for long messages. One [outbox](../desktop/renderer/chat/runtime/outbox.ts) per Being coordinates send order, attachment retries and cancellation across scenes. Its [store](../desktop/renderer/chat/runtime/queue.ts) persists unconfirmed messages. [Transport](../desktop/renderer/chat/runtime/transport.ts) prefetches history and the active stream. [Recovery](../desktop/renderer/chat/runtime/recovery.ts) classifies probes and replay events by scene. [History sync](../desktop/renderer/chat/history/sync.ts) manages pagination, cache and cursor ownership. [Local history](../desktop/renderer/chat/history/history-cache.ts) separates accounts and history epochs. With user confirmation, a legacy database contributes missing rows to a single account. Epoch changes restart sync from zero. Loading a search result leaves the sync cursor in place. [Reconciliation](../desktop/renderer/chat/history/reconcile.ts) matches local messages to persisted records.

Desktop [chat request diagnostics](../desktop/shared/chat/network.ts) distinguish timeouts, network failures, rejected credentials (401) and insufficient permissions (403). The proxy clears its 30-second timer when response headers arrive. Only locally generated errors carry `X-Portal-Chat-Error`. Upstream status, Content-Type and body pass through unchanged. Compare `[chat-network]` and `[chat-proxy]` in `client-runtime.log`. Proxy failures record source, path, method, stage, duration, status, category and available network codes without queries, credentials or bodies. Refresh history before resending after a timeout. Run `node tests/chat/chat-sessions-electron.mjs --send-errors` to check the messages and retry counts.

The [scene coordinator](../desktop/renderer/chat/runtime/scenes.ts) reads cached scene rows on initial restore, scene changes and manual refresh. Idle polls check active streams and incremental history without reloading archived bodies on empty responses. An empty timeline accepts sorted, deduplicated history directly. Existing timelines reconcile sequence numbers and local echoes.

[Streamed replies](../desktop/renderer/chat/models/being-reply.ts) retain the original question ID. Without a persistence receipt, a saved answer can complete a single streamed fragment only when its sequence immediately follows the confirmed question in the same scene and its text starts with the entire fragment. While streaming, only the live bubble appears. On completion or disconnection, [history reconciliation](../desktop/renderer/chat/history/reconcile.ts) fills that bubble with the saved text and sequence. Proactive messages, tool progress and independently saved rows stay separate. Run `pnpm test tests/chat/chat-activity-recovery.test.ts` to check both arrival orders and replay after a disconnect.

The top indicator tracks autonomous activity and clears at a reply boundary even if the transport stays open. The sidebar shows a scene failure for six seconds without clearing the transcript or scene list. After an ordinary send times out, release input and read history without resubmitting. Clear the timeout notice only after matching the saved request and its reply.

Desktop chat prefetches attachment metadata within the transcript cache window, with up to three background reads at once. Mounted rows share those reads. Markdown file links reserve the full card before local checks complete. Gateway thumbnails and direct image previews each have a 24 MiB cache budget. Direct image previews enter the cache after the IndexedDB transaction commits. If a partially visible loading placeholder is about to be replaced, the next visible message anchors the viewport. The coordinator also tracks the latest question, pending deliveries and active transfers. The [attachment reader](../desktop/renderer/chat/attachments/services/messages.ts) shares requests per account and caches the last 100 details written. Removing a queue entry releases file references and queue callbacks. Retryable entries keep their files. Mounted image previews release their local object URLs on unmount.

The [task observer](../desktop/main/subagent/tasks.ts) watches `ledger.json` and `task-*.jsonl`. Until the task directory exists, it tracks the next directory on the path so unrelated log writes do not refresh tasks and work items.

For a tool result, follow [stream events](../desktop/renderer/chat/runtime/stream.ts) through [run activity](../desktop/renderer/chat/models/run-activity.ts) to [call matching](../desktop/renderer/chat/models/tool-activity.ts). Each scene has its own live log. Renderers consume snapshots. A reply can end while a tool result is still outstanding.

The desktop shell, conversation, Library and Web use the same [semantic color roles](../desktop/renderer/shared/styles/_dialogue-palette.scss). The host passes a preset key with the palette to preserve its identity across frame and IPC boundaries. Use the primary action and its paired foreground for filled buttons, the accent for switches and sliders, and neutral overlays for hover and press. Imported colors and fonts remain active while the manual editors are hidden.

### Agent task environment

The [runtime lock](../scripts/portal-runtime/lock.json) pins Python 3.12.14, Node.js 24.22.3 and the Python wheels to the versions in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/scripts/primary-runtime/lock.json). On macOS, legacy service discovery and orphan recovery use the app’s Python in isolated mode. Windows builds include a [libuv patch](../scripts/portal-runtime/libuv-appcontainer.patch) for AppContainer pipes. The sandboxed [pnpm launcher](../scripts/portal-runtime/pnpm.cmd) tries native realpath first. If Windows denies the final path query, it checks each component inside the canonical Portal workspace and stops at links or inaccessible entries. Sandboxed pnpm keeps its store in the project’s `node_modules/.pnpm-store` so registration needs no directory link from a shared store. The Windows build patches the bundled pnpm shim writer to use the same path checks inside AppContainer. The [runtime installer](../desktop/main/portal/task-runtime.ts) checks the cached tools and distribution metadata before reuse and restores missing entries from the application.

Foreground and background Portal and workspace MCP servers use the bundled interpreters. The [startup environment](../desktop/main/platform/runtime-environment.ts) clears host overrides including `PYTHONHOME`, `PYTHONPATH`, `PYTHONEXECUTABLE`, `PYTHONPLATLIBDIR`, `NODE_OPTIONS` and `NODE_PATH`. Project virtual environments and local commands retain precedence in `portal_exec`. Chat advertises the runtime only while Portal is connected. Execution requires the configured permissions. The [Kit installer](../desktop/main/kits/install.ts) creates virtual environments with the bundled Python. Third-party dependencies may require a download.

On Unix, [Kit commands](../desktop/main/kits/runtime.ts) use a profile link to the bundled interpreters. Desktop refreshes the link on startup. Windows resolves commands through Portal’s search path. When the app moves, Desktop migrates commands with installation receipts that match the previous bundled interpreter, even while the old app exists. For Kit virtual environments built with that interpreter, it updates `pyvenv.cfg` and the interpreter link in place, preserving installed packages. Independent environments, other commands and imports without receipts stay unchanged. If a write fails, Desktop continues migrating the other Kits and retains the previous binary path in the local connection file for the next startup.

### Tool approvals

Executors use [AgentAdapter](../desktop/main/agent-bridge/types.ts) to request manual review through `confirmApproval`. The adapter cancels withdrawn calls and verifies scope before execution. A run policy describes the effective settings and grants no authority.

The [desktop dialog](../desktop/renderer/app/components/permissions.tsx) handles tool approval. Needs you handles questions, blockers and delivery review.

[ApprovalDialogs](../desktop/main/chat/approval-dialogs.ts) keeps live calls in memory and accepts a decision only for the current request ID. Collapsing the dialog or hiding the window leaves the request pending without a deadline. Quitting or switching connections cancels it.

Supervised file tools ask before reading, listing or searching outside the resolved workspace and before reading sensitive files. File changes bind consent to the target and its reviewed revision or absence. The desktop displays bounded before/after text and sends regular files to the OS trash only after rechecking their identity. Background processes and file receipts are scoped to their originating conversation within the host.

### Using local apps from Being and Pi

The [outbox](../desktop/renderer/chat/runtime/outbox.ts) records the command version. Older queued messages keep targeting the cloud even when their text starts with `/computer use`. Recovery changes the legacy command to `/cloud` and preserves the task text. It matches previously attempted sends against history using the original text. Direct sends and queue edits check that local control is available, a task is present and only one computer is selected. Failed validation leaves the draft or saved entry intact.

[Portal Computer](portal-computer-use.md) adds `/computer use` to desktop chat. Desktop advertises `computerProtocol: 1` when the native driver is present. On macOS the [Swift driver](portal-computer-use.md#运行路径) is statically linked into `heart-portal`. Being requests system permissions and directly starts the bundled Portal in `--desktop-computer` mode. [The platform adapter](../desktop/main/computer/native.ts) checks both processes before reporting access. The main conversation discovers `portal_computer` via `tools.computer`. Chats exposing only `portal_client` can specify `capability=computer` or a `computer.*` operation. Both routes enforce the same registration, scene, policy and image handling. The chat proxy keeps the batch example, background preference and draft safeguards inline even when attachment details require paging. The built-in Pi broker supplies the originating scene and its own task ID outside model arguments. The [desktop capability](../desktop/main/computer/capability.ts) follows the more restrictive of the current Portal and desktop policies, serializes requests and binds snapshots to the active connection, scene and task. With supervised access, a user can approve one step or the current computer-use turn. The local chat proxy identifies a unique active send and revokes its grant on replacement, completion or cancellation. Pi grants are separate and scoped to one task. Selecting Full access on a computer approval card releases only that pending operation after the device policy is saved, subject to executor overrides. Window or control changes invalidate input targets. The native driver releases references on cancellation, scene changes, screen lock and idle timeout. The macOS, Windows and Linux drivers filter the accessible tree before pagination. Desktop limits replies at control boundaries and returns a continuation offset. On macOS, individual observations and actions request a single-window image by default. Portal separates JPEG or PNG image blocks from the structured text for both callers.

The [batch runner](../desktop/main/computer/batch.ts) executes up to eight approved steps in sequence. Desktop validates the whole request against the individual operation schemas before approval. Read-only steps may span apps. A batch containing an action requires execution permission and stays in one window. Each step uses the latest snapshot. Desktop checks cancellation, caller identity and applicable permissions around each driver call. It can retry a missing window read once. On macOS it can recover a uniquely identified control before delivery. Draft entry with `if_empty:true` stops when the editor already has content. The result includes step receipts and the final snapshot. Only the final step can include an image, with `screenshot:true` at batch level.

The [window preview](../desktop/main/computer/preview.ts) belongs to the active Being, conversation and turn or subagent task. On macOS, with Screen Recording access, the main process starts the preview for the window identified by an approved operation. Setting `screenshot:false` omits the image from that tool result while keeping the local preview. Portal checks window ownership and streams frames over a [dedicated pipe](../desktop/main/computer/preview-pipe.ts) to the [upper-right overlay](../desktop/renderer/app/components/computer-preview.tsx). The same pipe carries the action type, sequence number and relative pointer position. Live frames and pointer updates stay out of chat history, model requests and tool results. Previewing leaves the Being window at its normal level. When the user chooses View app, Portal rechecks the current process and window ID before raising the shared window. Windows and Linux display individual screenshots returned by the tool. Dismissing the preview hides it for the rest of the turn or task and leaves action snapshots intact.

On macOS, both callers omit `activate` and `foreground` for ordinary background operations. Portal brings the same window forward under the existing approval only if the driver determines before delivery that a menu, dialog or native event requires focus. The model cannot force a selected window to the front. If the app has no readable window and the request specifies no window or snapshot, `computer.observe` or `computer.screenshot` can request one reopen with `app` and `foreground:true`. If input delivery is uncertain, inspect the result without repeating the input.

### Using Work from Being

Ordinary chat and `/work` share `portal_work`. The general catalog points to this tool via `tools.work`. Calling Work through `portal_client` returns a routing error. The `heart-portal work` CLI and structured calls share validated operation names and inputs before approval. Plugin descriptions only advertise operations allowed by the installed manifest.

The private `workdir-check` host command checks a resolved path against the current Being's managed folders and registered projects before starting a subagent outside the workspace. Connection changes stop waiting for approvals and interactive operations even if a handler cannot close its UI. Resource owners check for cancellation before committing and keep receipts for completed writes.

The [local registration](../desktop/main/portal/client-server.ts) advertises a port, credential and `capabilityProtocol: 2`. Upgrade Portal and Desktop together. A mismatch fails without replay or a shell fallback. The [composition root](../desktop/main/app/desktop-commands.ts) registers domain capabilities. The [runtime](../desktop/main/capabilities/runtime.ts) serves a fresh catalog to `portal_client {}`, validates operation input and coordinates approval and cancellation. Use a capability name to list operations and append `.help` for schemas and examples. UI, private host commands and subagent tools retain separate access boundaries. Catalogs and static help need no approval. The [operation policy](../desktop/main/capabilities/policy.ts) checks execution settings and delegates destructive confirmations to the resource owner. Changing connections invalidates pending calls, including a reconnect to the same endpoint. Desktop owns [action schemas and validation](../desktop/main/work/tool-input.ts) and tracks receipts. The [bridge test](../tests/chat/client-context-electron.mjs) checks that the shared field constraints match the action help.

Use `{}` for the catalog, `{"operation":"task"}` for actions and `{"operation":"task.create.help"}` for a single action. Help accepts an empty input object. The [group index](../desktop/main/work/commands.ts) lists operation names, summaries and required fields. Each action help returns a complete `toolExample` and an [inputSchema](../desktop/main/work/tool-schemas.ts) for the inner `input` object. Desktop validates against the same schema with Ajv before approval or dispatch. It rejects unknown keys without coercion. Empty dates clear due dates and `maxUtf8Bytes` counts UTF-8 bytes. Handlers still check permissions, ownership, models and versions. For `invalid_parameter`, inspect `field` (such as `runs[1].item_id`), `expected`, `allowed` and `suggested_call` before correcting the call. Task creation and updates accept `project_id`, `parent_id` and `goal_ids` as aliases for `projectId`, `parentId` and `goalIds`. Conflicting values fail before the write.

A plain `/work` turn includes [common calls](../desktop/shared/work/tool-examples.ts) using the same argument shapes as operation help. Task references get guidance specific to the requested action. Confirmed plans leave room for the main process to supply `splitRef`. The progress panel groups to-dos created by one request using the source conversation, message sequence and creation window.

Every action accepts `input`. Omit it or use `{}` for an action without arguments. A single resource ID can still use `id`. Supply only one of `id`, `input` and `input_json`. Flat callers can encode the object as `input_json`. If a Being `act` batch serializes `input` as text, Portal decodes one layer for Work and Computer. The result must be an object and goes through the same validation and permissions.

By default `task.list` shows tasks needing attention in this conversation. An empty default page suggests a scene query such as `{"operation":"task.list","input":{"scope":"scene","limit":2}}`. Use `scope:"all"` across the current Being. `task.attention` always filters to decisions. Both operations accept an integer `limit` from 1 to 20, defaulting to 20. [Pages](../desktop/main/work/reads.ts) also have an 8,192-byte budget. Reuse `next_cursor` as `cursor` on the same query until it is null. Keep the original `section` when paging through `task.get` details.

`task.note` and `task.ask` accept a scoped `request_id`. The receipt is persisted in the same transaction as the note or question. Retry with the original arguments.

### Work and delivery review

See [Work storage](work-storage.md) for the file layout, record relationships, workspace changes and recovery.

[Work requests](../desktop/main/work/requests.ts) share retry, conflict and cancellation handling for task creation, session starts and follow-ups. Cancellation during preflight releases the key. Once a ledger write begins, identical retries join it. [Request-owned edits](../desktop/main/work/runtime.ts) check cancellation and the active Being inside the ledger transaction. Receipts for submitted runs stay with the original ledger.

`task.create` registers a task. Dispatch it separately with `run.start`. The [creation ledger](../desktop/main/work/items.ts) scopes each `request_id` to a Being and source conversation. Matching retries join a pending operation or reuse a saved task. Conflicting inputs are rejected. New requests validate the selected executor and model and consult the imported catalog only for projects missing from the local registry. Cancellation or a Being change before the write stops creation. Once the write starts, the task and receipt persist together before the UI is notified.

After about six seconds, a keyed create can return `pending` once the write has started. Preflight checks still respect the original deadline and cancellation. After a pending reply or a timeout, call `task.create-status` in the original conversation with the original `request_id`. Reuse the original `scene_id` or `splitRef` if the transport omits the scene. Use the returned `item_id` for `created`, wait for `pending`, and retry with identical inputs and ID for `unknown` (no receipt). A `deleted` task stays deleted on retry.

Dispatch with `run.start` and the Work `item_id`. A `starting` or `unconfirmed` receipt suggests `run.status` with the same `item_id` and `request_id`. Passing only the item ID checks the latest launch. A `queued` task starts automatically when capacity is available. Legacy launches can supply `dispatch_id` in place of `request_id`.

For `run.send`, use the execution ID from `task.get`’s `latest_run.id` as `task_id` and put the follow-up in `message`. Supply a distinct `request_id` of 1–80 ASCII letters, digits, underscores or hyphens for each new operation. For `run.send` and `run.start-session` the [request ledger](../desktop/main/work/runs/requests.ts) records intent before submission and confirms the execution ID after acceptance. After about six seconds the tool can return a pending receipt once the intent is durable and the last cancellation check has passed. Preflight still observes the caller’s deadline. Omitting the ID generates a fresh one for each invocation.

Use `run.request-status` with the original `operation` and `request_id` in the same Being and conversation. Wait on `pending`. A `submitted` receipt identifies the execution, which can still be running. Check native history for `unconfirmed` and avoid resubmission. For `unknown`, verify the scope and retry with the original ID and inputs. Summaries reuse collected turns and bound live status lookups to about two seconds per lookup. Writes that require current state stop if it cannot be verified. Imported projects still require directory and alias resolution.

Scene progress and `task.list` with `scope="scene"` share the same task selection. Verified message references preserve the first source and deduplicate subsequent links by scene and sequence. An unconfirmed dispatch requires checking the original request. Neither `WORK_NEEDS_INPUT` nor `WORK_PROGRESS` creates a delivery, including on the first turn. Identical answers are idempotent. The continuation receipt records the resumed session. A Being reviewer acknowledges the assigned scene, result and plan with `delivery.review-start`. Acceptance remains a separate operation.

`POST /api/work/sessions/:id/track` binds a finished session and any recorded result once without dispatching. Launch records retain accepted prerequisite versions. Follow the `input` rows of `delivery.get` to the original results. The goal view and `goal.get` match identical criterion text and check the review, acceptance, plan, goal revision and upstream versions. These links support manual closure.

Only the [goal form](../desktop/renderer/work/goals/goal-editor.tsx) opens the [plan editor](../desktop/renderer/work/plan/editor.tsx). Finishing a plan updates the goal draft. Saving the goal sends its fields and [changed steps](../desktop/shared/work/plan.ts) to `POST /api/work/items/plan`. The [main process](../desktop/main/work/routes/plan.ts) checks the goal version, membership, project, task timestamps and launch state in one ledger transaction. A cycle or a conflict rolls back the goal and steps together. Dispatch waits for earlier writes and checks the task again.

Task settings own notifications, workspaces and per-task models. The project menu controls project defaults. Executor settings own connections and permissions. Templates copy requirements, assignments and dependencies with fresh IDs, manual launch and human review. Conversation proposals stay inline.

Continue discussion in the [task preview](../desktop/renderer/chat/components/work-task-preview.tsx) adds the task reference and note to the current draft, keeps attachments and waits for the user to send it. Before dispatch, omit `blocking` from `task.ask` and wait for the answer before calling `run.start`. When an existing run must wait for a decision, set `blocking: true` in the conversation that owns the current run and continue the same session after the user answers. The client checks the conversation for an answered blocker and removes `scene_id` before forwarding `run.send` to Pi.

In **Settings → Portal → Local settings**, client-managed configurations allow changing the default working directory. External configurations remain controlled by their original file. Selecting another directory prompts for a switch, a copy, or cancellation. Typed changes prompt on save. The [copy operation](../desktop/main/portal/workspace.ts) runs only on save, targets an empty folder, includes hidden files and preserves symlinks without following them. Work pauses dispatch and collects completed runs before the client stops the old process. After verifying the copy, the new process and the target path, the client commits the configuration and [updates task paths](../desktop/main/work/migration.ts) for the current Being. Tasks with a legacy Work directory override retain their original paths. Projects, worktrees and original sessions keep their existing bindings. A failed restart restores the previous configuration. An identical copy can be reused on retry. Home restores the saved directory for the account and Being.

Work uses the current Portal working directory at first dispatch, including for queued tasks. Legacy directory preferences no longer affect new tasks or sessions. [Historical roots](../desktop/main/work/workspaces.ts) identify only the same Being’s managed execution paths. Subsequent runs retain the original directory, using the local result record if the executor history is gone.

[Work](../desktop/main/work/projects.ts) creates managed directories under `Work/<Being endpoint hash>/<task, project or session ID>` in the configured workspace. The first dispatch uses the [directory selection](../desktop/shared/work/domain.ts) for a project, a Git worktree or a managed task. Assigning an existing independent task to a project preserves its directory. Use `useWorkDirectory: true` for a project that only groups tasks. Follow-ups keep the original working directory, including legacy `work-projects/execution` paths. Relative deliveries resolve against the run directory. Relative links in Markdown resolve against the document directory. Archived reports opened from chat, results and file history resolve related files within that delivery version. Snapshots remain in the client’s `work-projects/deliveries` store. Clicking a [Work file link](../desktop/shared/work/location.ts) in chat retrieves the archived snapshot for the current Being, result ID and file index. Previewing leaves review and read status unchanged. File links and the viewer share a [React context](../desktop/renderer/shared/components/local-file-context.ts) that survives component hot updates. [Local previews](../desktop/renderer/preview/lib/local-archive.ts) show DOCX body text and ZIP entry names without extracting files to disk.

[Delivery archival](../desktop/main/work/deliveries.ts) recognizes workspace-relative paths listed one per line. The [attention panel](../desktop/renderer/work/components/attention.tsx) lists files for the selected delivery version with expandable notes, or shows the full text for text-only deliveries. The panel and task preview use the delivery manifest. Current deliveries open and reveal the project original (`source`). When it is missing, the user can choose the archived snapshot (`path`). History, diffs and version copies always use snapshots.

Being sets the permission ceiling with Ask every time or Full access. The [executor registry](../desktop/main/agent-bridge/registry.ts) stores local overrides. Adapters declare supported choices and apply the current policy on start, resume and retry. External executors without per-tool consent are limited to viewing and syncing under Ask every time. Portal checks Pi restrictions before each tool call. Pending approvals still require a decision.

[Codex](../desktop/main/agent-bridge/codex-policy.ts) uses `never` and `danger-full-access` for full access. Its optional manual and automatic reviewers use read-only and workspace-write sandboxes respectively. Desktop verifies the thread receipt and reasserts the policy on turn submission. A mismatch stops submission. Desktop synchronizes the DeepSeek preset before each prompt and only accepts one-time grants for Antigravity requests. The coordinator never approves requests.

[Work session transport](../desktop/shared/work/transport.ts) keeps native Codex, DeepSeek and Pi requests intact. Other CLIs can accept binary uploads through [single-use receipts](../desktop/main/work/agent-uploads.ts) scoped to the Being, conversation and executor. Receipts expire after 15 minutes. Before `start` or `send` returns, the adapter [copies the files](../desktop/main/agent-bridge/attachments.ts) into a per-turn workspace folder for the CLI and subsequent retries. A retry returns 409 if a copy is missing or its size or SHA-256 digest has changed. Antigravity also receives image blocks when its ACP handshake advertises image support.

Executor adapters use turn-level errors from Codex, DeepSeek and legacy Gemini even when a completion flag is present. Pi uses the Portal ledger. [Antigravity ACP](../desktop/main/agent-bridge/antigravity-acp.ts) sometimes sends a standalone access denial warning followed by `end_turn`. The adapter recognizes this terminal diagnostic on completion, when opening older sessions and during native history replay. A discussion of HTTP 403 or a tool error alone does not fail the turn.

[Result collection](../desktop/main/work/runs/collection.ts) selects the declared files before archiving them. Missing or unreadable outputs block review and leave the execution history available for resubmission. Supplementing a pending delivery creates a new result ID and version. Previous decisions remain on the previous version. Adding task materials after acceptance leaves the accepted list intact. Automated review and downstream dispatch use the same archived paths and identify nested assets by their original relative paths.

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

### 首次来信

Desktop 和 Web 共用 [首次使用判定](../desktop/shared/home/onboarding.ts) 和 [信封组件](../desktop/renderer/shared/components/letter/envelope.tsx)。Home 的 `GET /v1/me/first-use` 返回 `read_at` 为空时自动展示来信。`requires_read` 决定是否必须读完，存量账号可选择稍后再读。两端按账号、Being 和版本隔离实例，重读使用同一组件。选择「稍后再读」或首次确认已读后，按 Home 环境、账号、Being 和来信版本在本地保存首次入列时间。主对话在分页前合并一条独立信封记录，已读状态取自 Home，重读或再次推迟不改变位置。记录不占用服务端消息编号，不发送给模型。推迟时间不跨设备同步。

取信与信封组件加载并行进行，期间两端复用启动加载页。[信封控件文案](../desktop/renderer/shared/locales/home-access.ts)跟随客户端语言切换，信件正文可独立切换语言。[信纸样式](../desktop/renderer/shared/components/letter/paper.scss)单独编译后注入 Shadow DOM。首次阅读和重读使用 Being-Letter-15 的中文原文。`GET /v1/me/initial-letter` 用于核对 Being 和来信版本，并提供英文正文。

首次来信支持点按或向左轻拉封条，反向拖动或手势取消时封条回位。主对话的[历史信封](../desktop/renderer/chat/components/letter-card.tsx)与大信封共用折面、印记和[封条绘制](../desktop/renderer/shared/components/letter/seal.js)。未读信保留红色封条，重读已读信直接抽出信纸。历史信封可见时，动画以它的位置为起点或终点。历史记录未挂载时保持当前对话的滚动位置。

阅读时点击「收起」、点击信纸外的空白或按 Esc 都会收信。首次收信向 `POST /v1/me/initial-letter/read` 提交原始 `being_id` 和 `version`，核对回执后折回信封并重新查询首次使用状态。失败时保留信纸供重试，并复查回执是否丢失。动画中按 Esc 只跳到动画终点。选择「稍后再读」、重读、切换语言或跳过动画均不会提交已读。
