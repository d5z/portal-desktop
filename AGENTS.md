# Town Client 开发约定

按[架构指南](docs/architecture.md#简体中文)确定功能归属和依赖方向。重构、校验、排错和验收时按需查阅 [pstack 原则](.agents/skills)。

## 改动原则与 Network

- 只解决实际问题。极低概率的防御分支先说明概率，用户确认后再加。单次逻辑就近内联，按独立职责拆分，避免空转发和多余的 `try/catch`。
- 外部输入在信任边界校验一次，内部依赖类型。帧消息核对窗口、origin、会话版本和结构。执行方检查权限、状态转换和写入条件。
- 页面业务请求走 `fetch(beings://...)`，IPC 可取本地凭据。只替换上游 origin，保留资源路径、接口名、方法、业务请求体、状态码、Content-Type 和原始错误正文。界面提示单独处理。
- 主进程限定受信路由并负责鉴权，禁止任意地址转接，真实 token 不进页面、参数或日志。模型请求只含协议字段，本地配置走内部通道，复用校验和回滚，验证通过后再应用。参考 `desktop/shared/home/api.ts`。

## 模块与状态

- 主进程管理资源和事务，preload 只暴露具名能力与可取消订阅。渲染层不导入 Node、Electron、主进程或 preload 实现。Web 只用浏览器能力。
- 协议按功能放在 `desktop/shared`，宿主能力放在 `shared/host`。功能协议不依赖 `DesktopAPI` 或 IPC 表。`types.ts` 只放声明。预检与实际请求共用方法表，协议变更检查两端、历史和插件兼容性。
- 异步操作由同一实例启动、取消、提交和释放。切换 Being 或会话后隔离旧结果。持久化成功再发布，失败保留恢复上下文。
- 区分目标、任务、轮次与交付物。引用、恢复和预览只读，派发、重试和验收需明确操作。重复回执不重复建任务，求助携带原任务和阻塞原因。

## React 与样式

- 局部状态留在组件，共享或需跨挂载保留的状态归实例模型。用 props 和回调传递数据，渲染时派生值。Effect 只同步外部资源并清理。列表用业务 ID，流式消息复用已完成内容。
- 优先复用控件和 `shared/styles` 变量。私有样式用同目录 `*.module.scss`。分别检查桌面壳和聊天帧，兼顾窄窗、键盘、触摸和减少动态效果。

## Git 提交与 Changelog

- Git 提交标题和正文统一使用英文。修复 Kaneo 工单时，使用 `fix(scope): summary` 标题，保留实际修复的 PB 编号。
- 单个工单在标题末尾标注编号，例如 `fix(work): exclude reference files from deliveries (PB-13)`。多个关联工单合并提交时，标题概括改动，正文每个工单单独一行，写明修复内容并以 `(PB-编号)` 结尾。每个编号在同一次提交中只出现一次。
- 整理 Changelog 时，将 `previous_tag` 设为上个版本标签，`target` 设为目标标签或 `HEAD`，用 `git log "$previous_tag..$target" --format='%B' | grep -E '\(PB-[0-9]+\)$'` 提取修复记录。按编号去重，结合 Kaneo 工单与实际改动，将面向用户的中文说明写入 [版本说明](desktop/RELEASE_NOTES.md)。

## 验证与交付

代码改动先跑 `pnpm run check` 和 `pnpm test`，按[检查清单](CONTRIBUTING.md#checks)补测。优先用真实客户端核对可见行为和持久化结果。

- 模型转接跑 `pnpm run build:chat` 和 `node tests/app/being-model-network-electron.mjs`，核对 Network 路径、请求体、状态码、原始响应和失败回滚。
- 对话与事项按[执行流程](docs/architecture.md#从编辑任务到验收)验证阻塞恢复、成果预览、验收和重开。文件预览补跑 `node tests/preview/local-file-preview-electron.mjs`。执行器用当前 Portal 和 Pi 跑 `pnpm run test:subagent-runtime`，检查满载排队及恢复后只启动一次。
- 分发沿用 Apache-2.0 和 Dimension 5 Pte. Ltd. 署名，保留上游声明和证书身份，根目录与 `plugins/sdk` 的 `LICENSE`、`NOTICE` 保持一致。

更新相关文档，交付时说明真实服务、测试替身和跳过项。
