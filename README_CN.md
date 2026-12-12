# Portal Desktop

[English](README.md) · 简体中文 · [下载客户端](https://github.com/d5z/portal-desktop/releases) · [版本说明](desktop/RELEASE_NOTES.md)

连接已有的 Being，在同一个窗口里讨论需求、分派本机工作、检查交付，也可以浏览小镇和管理文件。

## 首次连接

1. 安装对应系统和处理器的发行包。macOS 用户先将应用拖入「应用程序」再打开。
2. 选择「连接我的 Being」，粘贴完整的 Loom 连接链接。链接包含访问凭据，请勿把它放进问题报告或截图。
3. 确认 Portal 名称、工作目录和工具权限，保存并连接。本机运行状态与 Being 连接状态可以分别查看。
4. 需要使用 Town 时，在小镇入口完成配对。Town 身份与 Being 连接分开管理。

关闭窗口后可从托盘或 Dock 返回。退出客户端会停止随客户端启动的临时 Portal。单独启用的后台 Portal 可在客户端退出后继续工作。客户端自启和后台服务分别设置。

## 从对话到验收

在主对话输入 `/work 帮我整理本周的反馈，产出分类清单和一份摘要。先给我看计划。`

1. **确认目标。** 在方案卡检查预期结果、执行器、步骤、前置依赖和验收标准。可以编辑方案、保留草稿，或选择创建后开工。
2. **跟进执行。** 独立任务可以并行。依赖任务会等前置任务验收后再启动。可选择内置 Subagent 或已连接的执行器。在对话顶部查看进度，在「事项」中按目标、项目、列表或看板查看任务。
3. **处理阻塞。** 从进度面板或「待你处理」打开问题。需要补充要求时选择继续讨论，确认草稿后再发送。连接状态未知时，先刷新原执行记录再决定是否重试。
4. **核对交付。** 打开文件和对应任务要求，记录验收依据。审核报告单独保留。要求变更后需要按新版本复核。退回时可在原会话补充返工意见，验收通过后可在「成果」回看交付。

参阅[事项使用指南](docs/work.md)，了解如何设置依赖、处理答复、返工和排查派发问题。只需临时委派一件事时，可在对话输入 `/subagent`。运行本机工具前请检查工作目录与权限。命令以当前系统用户的权限执行。

## 其他功能

| 入口 | 用途 |
| --- | --- |
| 对话 | 切换场景、保留草稿、排队发送、使用智能交互组件、搜索历史、引用消息、上传附件和查看工具调用 |
| 文件与浏览器 | 查看本机和 Home 文件，在分栏中预览文档、图片和网页 |
| 小镇 | 浏览篝火、围炉、书架、卷轴与种子花园，管理联系人和私信 |
| 工具库 | 管理应用、Kit 和插件，查看连接与授权范围 |
| 设置 | 选择模型、外观、工具权限和后台运行方式，检查更新并导出诊断信息 |

## 插件开发

- 从[第一个插件](DEVELOPER-API-SDK.md#快速开始)开始，用清单和一个 HTML 页面将文字放入对话草稿。
- 在[Grove SDK 指南](DEVELOPER-API-SDK.md#grove-插件-sdk)查找页面、命令、权限与事件。使用 [TypeScript 类型包](plugins/sdk/README.md)核对方法签名。
- 参考[事项示例](plugins/work-example)和[任务问答与回执](DEVELOPER-API-SDK.md#任务问答与回执)，实现从目标、派发到交付验收的协作。
- 移植 Cordis 插件前，先查看 [DSH 宿主支持的服务与限制](plugins/DSH-COMPATIBILITY.md)。

## 从源码运行

需要 Git、Node.js 22.12 或更新版本、npm、稳定版 Rust 及系统编译工具。macOS 使用 Xcode Command Line Tools，Windows 使用 Visual Studio C++ 构建工具。请在仓库根目录运行以下命令。

```sh
git submodule update --init --recursive
npm ci
npm run build:portal
npm start
```

| 命令 | 验证或输出 |
| --- | --- |
| `npm run typecheck` 和 `npm test` | 类型检查和单元测试 |
| `npm run build:chat` 后执行 `node tests/work/work-electron.mjs --work-chat-collaboration-plan` | Electron 主对话与目标方案 |
| `npm run test:subagent-runtime` | 本机 Portal 和内置执行器 |
| `npm run test:all` | 包含构建、Rust 测试和桌面回归，结果写入 `test-results/` |
| `npm run package` 或 `npm run make` | 生成可运行应用或分发包 |
| `npm run dev:web` | 启动[独立网页版](web/README.md) |

## 许可

项目采用 [MIT 许可](LICENSE)。感谢 [Loom](https://github.com/baiye0/loom-local)、[Heart Portal](https://github.com/baiye0/heart-portal)、[Beings Town](https://beings.town/)、[Town Client SDK](https://github.com/jeremyliu16/beings-town-client-sdk) 和 [BeingDesktop](https://github.com/GuangCZ/BeingDesktop)。[Heart Portal](resources/HEART-PORTAL-LICENSE)、[React Bits](desktop/renderer/shared/components/react-bits-stack/LICENSE.md)、[Animate UI](desktop/renderer/shared/components/animate-ui.LICENSE.md) 和其他第三方资源保留各自的许可。
