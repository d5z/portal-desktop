# Town Client 开发约定

适用于 Electron 客户端、Web 客户端和插件宿主。参考 DeepSeek Harness 的[模块规范](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/AGENTS.md)、[客户端状态归属](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/AGENTS.md)和[样式规范](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/web-styling.zh.md)，沿用本仓库的进程边界和构建方式。

## 改动原则与 Network

1、防过度防御：几乎不会发生的边界问题，先讲清概率，让用户确认后再加，不准为了"理论上更稳"私自膨胀代码。

2、入口单次校验：外部数据只在边界校验一次，内部靠类型系统流转，禁止层层重复判断。

3、拒绝提前抽象：单次使用的逻辑就近内联，不随意拆无意义的 helper。

4、控制复杂度：非必要不用 try/catch，能一个函数清晰搞定的别硬拆。

5、Network 接口规范：参考 Heart 的 `desktop/main/chat/proxy.ts` 和 Home 的 `desktop/main/home/network.ts`、`desktop/shared/home.ts`。页面发起的业务接口通过 `fetch(beings://...)` 转接，让 DevTools Network 能看到请求、状态和响应；IPC 可用于取得本地访问凭据，不代替可观察的业务请求。

- beings URL 沿用对应服务的 API 资源路径和接口名称，只替换服务 origin，不在路径中额外拼接上游域名、IP、`proxy` 或功能包装前缀，也不把具体接口改名为通用 `model` 等操作。例：Heart `beings://chat/api/llm/config`，Home `beings://desktop/api/v1/me/kit-catalog`，自部署模型 `beings://desktop/llm/{being_id}/v1/chat/completions`。
- 上游地址映射与真实鉴权由主进程管理，沿用现有受信入口和路由范围；真实 token 不放入页面 URL、请求参数或日志，不把转接入口做成任意地址代理。
- 保留 HTTP 方法、上游状态码、Content-Type 和原始错误正文，不把失败包装成 200 或仅返回改写后的提示。界面需要简短提示时，与 Network 原始响应分开处理。
- Network 的请求体必须与上游实际业务请求一致。模型接口只传模型协议字段，不混入客户端的 workspace、权限、进程路径或整份 settings；本地配置准备与保存结果通过内部通道处理。不能仅把保存设置的请求改成模型接口名称。
- 转接复用原有业务事务、校验和回滚；配置必须验证成功后才能应用。修改后检查 Network 中的实际接口路径、状态码与响应正文。

## 代码归属与依赖方向

[架构指南](docs/architecture.md#简体中文)列出功能入口与依赖方向。先按业务找目录，再按职责放文件。仅在有独立变化原因时拆分，避免按行数切文件、预建空目录、为每层增加转发类或集中再导出内部实现。

| 位置 | 职责 |
| --- | --- |
| `desktop/main/app` | `bootstrap.ts` 组装依赖，`protocol.ts` 分发受信请求。业务模块不能反向加载启动入口。 |
| `desktop/main/<功能>` | 持有本地资源、权限与事务。以 Work 为例，`network.ts` 分发请求，`routes/` 处理 HTTP，`queries/` 读取数据，`runs/` 管理执行。存储和执行规则独立于 HTTP。 |
| `desktop/preload` | 暴露最小、具名的宿主能力，订阅提供取消函数。渲染层不导入 Node、Electron、主进程或 preload 实现。 |
| `desktop/shared`、`plugins/sdk` | 前者放跨进程协议和纯逻辑，后者定义插件可见接口。`types.ts` 只放类型和声明，运行时解析与校验由对应协议模块导出。 |
| `desktop/renderer/<功能>` | `page.tsx` 组合页面，`components/` 呈现交互，`hooks/` 连接 React 生命周期。`models/` 管理状态与派生值，`services/` 对接外部能力，`runtime/` 协调长生命周期操作。后三者不依赖组件、Hooks 或样式。 |
| `desktop/renderer/shared`、`web/` | 前者承载已有跨功能复用的组件、工具和样式，不反向依赖具体功能。Web 入口只引入浏览器可用的能力。 |

## 协议与执行生命周期

- 跨端资源路径、请求方法和消息字段由协议模块统一定义。参考 `desktop/shared/llm.ts`，预检与实际请求使用同一份方法表。修改协议时同步检查生产者、消费者、历史记录和插件兼容性。
- 帧间消息在入口核对来源窗口、允许的 origin、会话版本和消息结构。授权、状态转换和写入前置条件由实际执行方检查。界面隐藏、模型提示词都不能代替授权。
- 一次异步操作由一个明确的所有者管理启动、取消、提交和释放。切换 Being 或会话后，旧请求不能覆盖新状态。持久化成功后再发布变更，失败保留可恢复的上下文。
- 区分目标、任务、执行轮次和交付物的标识。打开引用、恢复历史和预览成果只读。派发、重试、验收需要明确动作，重复回执不能重复创建任务。阻塞求助应携带原任务及阻塞原因。

## React 与样式

- 父级已知的数据通过 props 和回调传递。局部交互留在组件，跨视图共享或重挂载后需保留的状态由对应实例的模型持有。派生值在渲染时计算，避免用 Effect 将 props 镜像到 state。
- Hooks 在顶层调用。Effect 只同步外部资源，依赖反映实际重建条件，清理本次注册的监听、计时器和请求。仅在 Effect 触发的回调中用 `useEffectEvent` 读取最新值。外部订阅保持 subscribe 和未变化快照的引用稳定。
- 列表用业务身份作 key。组件定义放在模块作用域。只为确有成本的计算、渲染或需要稳定引用的接口做记忆化。流式消息复用已完成的内容，结束后检查高亮、链接、复制和滚动锚点。
- 先复用已有控件和 `shared/styles` 的语义变量。组件私有样式用同目录 `*.module.scss`。大型模块按界面职责拆成 Sass 分文件，由原入口按层叠顺序 `@use`。功能级样式随功能放置，跨功能主题与明暗色由公共样式维护。
- 桌面壳和聊天帧分别检查 `app/styles.scss` 与 `chat/document.scss` 的引入关系。支持窄窗口、键盘焦点、触摸和减少动态效果。测量布局前等实际动画结束。

## 验证与交付

| 改动 | 验证 |
| --- | --- |
| 类型、依赖与逻辑 | `npm run check` 汇总客户端与 SDK 类型、架构、React 和样式检查，再运行 `npm test`。架构边界见 `tests/architecture.test.ts`，文档链接和脚本入口见 `tests/repository.test.ts`。 |
| React、样式与 Web | 静态检查已包含在 `npm run check`。Web 改动另运行 `npm run test:web-styles`。 |
| 许可、署名与分发 | 项目采用 Apache-2.0，公司署名用 Dimension 5 Pte. Ltd.。保留上游声明和证书身份。同步根目录与 `plugins/sdk` 的 `LICENSE`、`NOTICE`，运行 `npm run test:distribution`。桌面资源变更另跑 `npm run package`，macOS 本地测试使用 `PORTAL_DESKTOP_MAC_LOCAL_TEST=1`。 |
| 模型与转接 | `npm run build:chat` 后运行 `node tests/app/being-model-network-electron.mjs`，检查成功、错误正文和验证失败后的配置。 |
| 对话与事项 | `npm run test:chat-sessions`，按改动补跑 `npm run test:work-journey` 和 `npm run test:local-file-preview`。自动执行面板用 `node tests/work/work-electron.mjs --work-task-goals`，插件与原生端联动用 `npm run test:work-plugin-journey`。从主对话检查目标拆分、执行器与 Subagent、阻塞恢复、成果预览、验收和重开状态。 |
| 执行器与队列 | 使用当前构建的 Portal 和 Pi，运行 `node tests/portal/pi-tool-bridge.mjs` 和 `npm run test:subagent-runtime`。用 `npm run test:subagent-runtime -- --work-default-directory` 验证默认目录、满载排队、恢复后只启动一次及验收。 |

回归测试针对用户可见结果和持久化状态。优先运行真实客户端，只替换测试所需的外部服务。交付时区分真实服务、测试替身和跳过的项目。同步更新现有说明，清理失效或重复的章节。
