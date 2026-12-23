# Being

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

在「设置 → 模型 → subagent」中添加并验证自部署模型或自定义 API。在主对话方案卡或「事项」中为各任务选择「内置 Subagent」和模型。并行任务可选不同模型，执行中改选会在下一轮续聊或重试时生效。

参阅[事项使用指南](docs/work.md)，了解如何设置依赖、处理答复、返工和排查派发问题。只需临时委派一件事时，可在对话输入 `/subagent`。运行本机工具前请检查工作目录与权限。

### 本机访问模式

默认使用「标准访问」，命令在沙箱内运行。目录授权卡底部的「此任务内允许」和「始终允许」只决定该范围的授权期限。若命令沙箱覆盖明确禁止访问或禁止编辑的文件或文件夹，命令会被阻止。可选用不含这些受限项的较小工作区。

授权卡顶部与「本机权限」共用访问模式。确认开启「完全访问」后，当前 Being 的主对话、事项与内置子代理可以按当前系统账户权限运行命令，常规本机文件与命令操作免询问。程序可读写或删除项目外文件并联网，Portal 无法逐项拦截。命令执行开关、系统许可和 Portal 的覆盖、删除及独立外发确认仍然有效。

该设置在任务结束和正常重启后保留。上次异常退出且无法确认撤权是否保存时，恢复标准访问。事项请求缺少提交标识时，当前对话必须只有一条正在处理的消息。两种模式下，读取或修改事项数据前都会先弹窗确认来源。确认只对当前模式下的这条消息有效，任务、执行器和具体操作仍按各自的权限规则检查。可从主对话、事项顶部或本机权限切回标准访问。切回后原有规则恢复，已发生的操作不会撤销。请核对尚无法确认停止的进程和结果未知的提交后再重试。

## 操作本机应用和浏览器

启动 Portal 后，在桌面对话中输入 `/computer use` 查看「本机操作」说明，或直接输入 `/computer use 告诉我 Chrome 当前标签页的标题。`。需要内置 Pi 子代理处理时，使用 `/subagent /computer use` 加任务。使用云电脑时，输入 `/cloud` 加任务。

请保持来源对话打开。本机操作跟随 Portal 的「每次询问」或「完全访问」权限。完全访问时，新请求跳过常规审批。已弹出的审批仍需逐项确认。macOS 的本机操作已集成在 Portal 中。打开 Being「设置 → Portal → 本机操作授权」，为 Being 开启「辅助功能」以读写控件。需要截图和预览时再开启「屏幕录制」。

macOS 开启「屏幕录制」后，对话右上角会实时预览目标窗口。实时画面仅在本机显示。独立指针标出操作位置，Being 不会因预览而置顶。点「查看应用」可切到正在操作的窗口。观察和操作默认还会向模型发送单张窗口截图。若想保留本机预览但不向模型发送截图，请在任务里说明“只读控件，不发截图”。密码和验证码由你在应用里输入。详见 [Portal Computer 使用与权限](docs/portal-computer-use.md)。

## 其他功能

在**设置 → 外观与阅读 → 消息布局**中选择「对话流」，聊天和事项会话的回复就会铺满可用宽度，方便查看代码、图表和长报告。默认使用「气泡」。切换时会保留草稿。

在**设置 → 通用 → 界面语言**中可选择简体中文、English 或跟随系统。保存后立即生效，无需重启。默认按系统偏好顺序选择支持的语言，均不匹配时使用英文。

在**设置 → 通用 → 本地缓存**中点击「清理缓存」，可查看网络缓存估算大小，确认后清理客户端和内置浏览器的网络及代码缓存。勾选安装包选项还会移除当前和更早版本的更新下载。登录状态、离线网页数据、对话、事项、插件和回滚备份都会保留。请勿直接删除整个客户端数据目录。

更新安装成功后，客户端会自动删除对应的安装包。下载后直接退出会清除本次暂存内容，下次更新需重新下载。macOS 保留最近一次成功更新的回滚副本。旧版创建、无法与更新记录配对的备份保持原样。

| 入口 | 用途 |
| --- | --- |
| 对话 | 切换场景、保留草稿、排队发送、使用智能交互组件、搜索历史、引用消息、上传附件和查看工具调用 |
| 文件与浏览器 | 查看本机和 Home 文件，在分栏中预览文档、图片和网页 |
| 小镇 | 浏览篝火、围炉、书架、卷轴与种子花园，管理联系人和私信 |
| 工具库 | 管理应用、Kit 和插件，查看连接与授权范围 |
| 设置 | 选择模型、外观、工具权限和后台运行方式，检查更新并导出诊断信息 |

在桌面主对话发送本地附件时，客户端会把核验过的绝对路径提供给 Heart，方便 Being 定位原件。路径可能包含系统用户名和目录名。修改原件仍需你明确提出要求并授予本机写入权限。

## 插件开发

- 从[第一个插件](DEVELOPER-API-SDK.md#快速开始)开始，用清单和一个 HTML 页面将文字放入对话草稿。
- 在[Grove SDK 指南](DEVELOPER-API-SDK.md#grove-插件-sdk)查找页面、命令、权限与事件。使用 [TypeScript 类型包](plugins/sdk/README.md)核对方法签名。
- 参考[事项 API](plugins/sdk/work.d.ts)和[任务问答与回执](DEVELOPER-API-SDK.md#任务问答与回执)，实现从目标、派发到交付验收的协作。
- 移植 Cordis 插件前，先查看 [DSH 宿主支持的服务与限制](plugins/DSH-COMPATIBILITY.md)。

## Agent 任务环境

桌面版随包提供 Python、Node.js、pnpm 和 Pi。Portal 在首次使用时将运行时复制到用户目录，前台和后台共用。Agent 可以在 `portal_exec` 中直接运行 `python3`、`python`、`node`、`pnpm run` 和 `pnpm exec`。项目自己的虚拟环境和本地命令优先，默认沙箱执行时无需联网安装基础库。

内置 Python 可用 NumPy 和 pandas 分析数据，用 Pillow 处理图片，用 python-docx、python-pptx、openpyxl 和 XlsxWriter 读写办公文档，用 pypdf 处理 PDF。首次加载多种原生库时可将本次命令的 `timeout_secs` 设为 120。依赖版本见[运行时锁文件](scripts/portal-runtime/lock.json)。

## 从源码运行

运行 [Web 和 SDK 检查](CONTRIBUTING.md#checks)需要 Git、pnpm 11.28.5 和 Node.js 22（至少 22.13）或 24 及以上版本。构建桌面端还需稳定版 Rust 和系统编译工具。macOS 使用 Xcode Command Line Tools，Windows 使用 Visual Studio C++ 构建工具。

```sh
git clone --recurse-submodules https://github.com/d5z/portal-desktop.git
cd portal-desktop
pnpm install --frozen-lockfile
pnpm run build:portal
pnpm start
```

已有仓库可在构建前运行 `git submodule update --init --recursive`，取回客户端锁定的 Heart Portal 版本。macOS 本机测试打包用 `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run package`。

| 命令 | 验证或输出 |
| --- | --- |
| `pnpm run check` 和 `pnpm test` | 类型、架构、React 和样式检查，再运行测试套件 |
| `pnpm run build:chat` 后执行 `node tests/work/work-electron.mjs --work-chat-collaboration-plan` | Electron 主对话与目标方案 |
| `pnpm run test:subagent-runtime` | 本机 Portal 和内置执行器 |
| `pnpm run test:all` | 包含构建、Rust 测试和桌面回归，结果写入 `test-results/` |
| `pnpm run package` 或 `pnpm run make` | 生成可运行应用或分发包 |
| `pnpm run dev:web` | 启动[独立网页版](web/README.md) |

## 参与贡献

先看[代码结构和模块职责](docs/architecture.md#简体中文)。[贡献指南](CONTRIBUTING.md#简体中文)介绍如何反馈问题、运行本地检查，以及如何在未安装 Rust 的环境中验证两种 Web 发行包和插件 SDK。

## 许可与署名

Being、Grove 插件 SDK 和 [Heart Portal](https://github.com/d5z/heart-portal/blob/main/LICENSE) 均采用 [Apache-2.0 许可](LICENSE)。署名和历史许可见 [NOTICE](NOTICE) 和 [Heart Portal 的声明](https://github.com/d5z/heart-portal/blob/main/NOTICE)。插件命名、衍生版本和企业部署请参阅[品牌使用指南](BRAND_GUIDELINES.md#简体中文)。

随附组件保留各自的许可。[React Bits](desktop/renderer/shared/components/react-bits-stack/LICENSE.md) 和 [Animate UI](desktop/renderer/shared/components/animate-ui.LICENSE.md) 的 Commons Clause 对组件本身的再分发有限制。另见 [Lucide 图标](desktop/renderer/shared/icons/lucide.LICENSE)和[字体许可](desktop/renderer/chat/assets/fonts/OFL.txt)。

感谢 [Loom](https://github.com/baiye0/loom-local)、[Heart Portal](https://github.com/d5z/heart-portal)、[Beings Town](https://beings.town/)、[Town Client SDK](https://github.com/jeremyliu16/beings-town-client-sdk) 和 [BeingDesktop](https://github.com/GuangCZ/BeingDesktop)。
