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
| 聊天流与重放 | [会话调度](../desktop/renderer/chat/runtime/scenes.ts) · [流处理](../desktop/renderer/chat/runtime/stream.ts) | 会话拥有运行实例，流实例负责请求、计时和清理 |
| 思考与工具记录 | [轮次活动](../desktop/renderer/chat/models/run-activity.ts) · [工具回执](../desktop/renderer/chat/models/tool-activity.ts) | 每个流实例持有独立记录，界面读取已发布的快照 |
| 事项 | [接口分发](../desktop/main/work/network.ts) · [查询](../desktop/main/work/queries) · [执行](../desktop/main/work/runs) | 查询只读，执行模块负责派发与生命周期，路由处理 HTTP |
| Web 部署 | [浏览器入口](../web/main.tsx) · [服务入口](../web/server.mjs) · [部署方式](../web/README.md) | 浏览器负责页面和本地连接，独立服务负责静态资源与转接 |
| 插件 | [SDK](../plugins/sdk/README.md) · [宿主](../desktop/main/plugins) · [兼容性](../plugins/DSH-COMPATIBILITY.md) | SDK 定义公开契约，宿主校验权限并释放订阅 |

### 跨端改动放在哪里

- **桌面通知**　从[事件参数表](../desktop/shared/desktop-events.ts)开始。[主进程](../desktop/main/app/events.ts)按通道发送对应参数，[preload](../desktop/preload/events.ts)剥离 Electron 事件，只向页面暴露具名订阅。注册订阅的组件负责调用返回的取消函数。见[窗口隔离和清理测试](../tests/app/desktop-events.test.ts)。
- **Home 连接器**　[协议表](../desktop/shared/home.ts)声明 HTTP 方法、资源路径和允许的 JSON 字段。preload 直接构造 Home 的查询参数和请求正文。[主进程](../desktop/main/home/network.ts)处理预检和访问控制，[连接器](../desktop/main/home/connectors.ts)校验业务字段并通过 HomeClient 发出请求。Network 保留上游状态、内容类型和错误正文，界面单独处理冲突提示。打开授权页和领取本机访问凭据仍用 IPC。
- **会话恢复**　桌面和 Web 复用[目录校验](../desktop/shared/chat-scenes.ts)，检查名称、重复 ID 和当前会话归属。[桌面](../desktop/main/chat/scene.ts)与 [Web](../web/scenes.ts)各自管理存储、旧版 ID 格式及恢复策略。读取失败时保留原数据。
- **随包插件**　[打包清单](../desktop/main/plugins/bundled.ts)由 Forge 和插件宿主共用。安装请求只能按清单 ID 选择受信目录，宿主读取包后核对 manifest，再请求用户确认。见[多插件与身份错配测试](../tests/plugins/bundled-plugins.test.ts)。

### 沿一条事件找代码

以聊天工具回执为例。实时事件与重放事件进入同一个 `applySceneEvent`。流实例把 `tool_result` 交给 `RunActivity`，由 `completeToolActivity` 匹配调用标识。仍有并发工具未结束时，界面继续显示执行状态。回复结束只会结束思考记录，未收到结果的工具仍待确认。

修改回执匹配时从[工具测试](../tests/chat/tool-activity.test.ts)开始。修改快照或恢复时看[活动记录测试](../tests/chat/run-activity.test.ts)和[流式恢复测试](../tests/chat/chat-activity-recovery.test.ts)。界面行为用 `npm run test:chat-sessions` 验证。

### 从编辑任务到验收

1. [自动执行面板](../desktop/renderer/work/projects/automation.tsx)从[事项模型](../desktop/renderer/work/models/work.ts)读取尚未提交的字段，其余值来自当前任务。单独保存前置关系时，保留未提交的指令和触发条件。
2. [事项路由](../desktop/main/work/routes/items.ts)处理请求。[执行规则](../desktop/main/work/runs/lifecycle.ts)检查当前前置交付和任务状态。[派发](../desktop/main/work/runs/dispatch.ts)和[自动执行](../desktop/main/work/runs/automation.ts)在真正启动时复查条件。等待期间前置任务被重开，队列中其他满足条件的任务仍能开工。
3. [共享规则](../desktop/shared/work/domain.ts)计算待验收和阻塞状态。预览只读，确认验收要对应用户看到的交付物和计划版本。旧轮次的审核结果不能关闭重开的任务。

规则变动先跑 [Work 测试](../tests/work/work-items.test.ts)。界面联动可在 `npm run build:chat` 后运行 `node tests/work/work-electron.mjs --work-task-goals`，跨插件验收用 `npm run test:work-plugin-journey`。

## English

The desktop shell and Web client share browser-safe Chat, Town and UI code. The arrows above represent source dependencies. Desktop pages access native capabilities through preload and trusted protocol requests. The main process owns authorization, credentials and writes. Web browser modules stay independent of the Node server and proxy.

[Desktop event payloads](../desktop/shared/desktop-events.ts) are shared by the sender and [preload subscriptions](../desktop/preload/events.ts). The caller owns the unsubscribe function. Only named subscriptions reach the page. [Home routes](../desktop/shared/home.ts) define the method, path and accepted JSON fields for both the client and [request dispatch](../desktop/main/home/network.ts). DevTools shows the Home query, request body and original response. Preload translates conflicts for the UI. Desktop and Web share [scene directory validation](../desktop/shared/chat-scenes.ts) while each keeps its storage and legacy ID rules. Forge and the plugin host read the same [list of bundled plugins](../desktop/main/plugins/bundled.ts).

Start at [bootstrap](../desktop/main/app/bootstrap.ts) to see which services handle [local protocol requests](../desktop/main/app/protocol.ts). For a model change, follow the [shared protocol](../desktop/shared/llm.ts) and verify the original method, response status and body in [Electron Network tests](../tests/app/being-model-network-electron.mjs). Keep credentials in the main process. [Web deployment](../web/README.md) uses a separate [server](../web/server.mjs) and [proxy](../web/proxy.mjs).

For a tool result, follow [stream events](../desktop/renderer/chat/runtime/stream.ts) through [run activity](../desktop/renderer/chat/models/run-activity.ts) to [call matching](../desktop/renderer/chat/models/tool-activity.ts). Each scene has its own live log. Renderers consume snapshots. A reply can end while a tool result is still outstanding.

For Work, the [model](../desktop/renderer/work/models/work.ts) keeps only edited draft fields. [Routes](../desktop/main/work/routes) handle HTTP and [queries](../desktop/main/work/queries) read persisted data. [Execution](../desktop/main/work/runs) rechecks prerequisites before a queued task can start. An acceptance applies to a specific delivery and plan version. The [plugin SDK](../plugins/sdk/README.md) exposes the type contract, and the [plugin host](../desktop/main/plugins) enforces permissions. Run `npm run test:work-plugin-journey` to check that a stale acceptance is rejected and a dependent task starts once.

## Checks / 验证

- `npm run check` runs TypeScript, architecture, React and style checks after `npm ci`. 插件 SDK 的公开声明单独执行严格类型检查，无需构建 Portal 或安装签名证书。
- [Architecture tests](../tests/architecture.test.ts) check local synchronous import cycles and layer boundaries. 类型依赖和异步加载不计入同步环，跨进程限制仍检查显式的类型导入和动态导入。
- [Contributing](../CONTRIBUTING.md) lists targeted checks. [开发约定](../AGENTS.md)列出需要真实客户端验证的场景。
