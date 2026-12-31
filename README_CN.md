# Being

[English](README.md) · 简体中文 · [下载客户端](https://github.com/d5z/portal-desktop/releases) · [版本说明](desktop/RELEASE_NOTES.md)

连接 Being，在同一个窗口里讨论需求、分派本机工作、检查交付和管理文件。

在「关于 Being」中可以查看当前连接状态、模型、工具数量和记忆信息，仅显示当前 Being 提供的资料。

## 首次连接

1. 安装对应系统和处理器的发行包。macOS 用户先将应用拖入「应用程序」再打开。
2. 正式包连接 CN。登录后使用账号绑定的 Being。首次从预览版切换到正式版时需要重新登录，原有档案仍保留在本机。若使用手动连接，请保管好含凭据的 Loom 链接。
3. CN 正式版通过 Home 自动连接后，可使用设备中继（Relay）连接本机 Portal。使用前请在「设置 → Portal」中确认名称和工作目录，并检查工具权限。CN 和 PRE 的 Home 中继账号在模型验证通过后都能使用内置 Pi 执行器。CN 自部署模型显示为 `default`，PRE 按实时列表选择。
4. RC 和 Beta 包沿用 PRE，在小镇入口完成配对后可使用篝火、围炉和私信。正式包不包含小镇功能。

关闭窗口后可从托盘或 Dock 返回。通过 Home 自动连接时，退出客户端会停止本机 Portal。手动连接时，单独启用的后台 Portal 可在客户端退出后继续工作。客户端自启和后台服务分别设置。

## 从对话到验收

在主对话输入 `/work 帮我整理本周的反馈，产出分类清单和一份摘要。先给我看计划。`

1. **确认目标。** 在方案卡检查预期结果、执行器、步骤、前置依赖和验收标准。可以编辑方案、保留草稿，或选择创建后开工。
2. **跟进执行。** 独立任务可以并行。依赖任务会等前置任务验收后再启动。可选择内置 Subagent 或已连接的执行器。在对话顶部查看进度，在「事项」中按目标、项目、列表或看板查看任务。
3. **处理阻塞。** 从进度面板或「待你处理」打开问题。需要补充要求时选择继续讨论，确认草稿后再发送。连接状态未知时，先刷新原执行记录再决定是否重试。
4. **核对交付。** 打开文件和对应任务要求，记录验收依据。审核报告单独保留。要求变更后需要按新版本复核。退回时可在原会话补充返工意见，验收通过后可在「成果」回看交付。

在「设置 → 模型 → subagent」中添加并验证自部署模型或自定义 API。在主对话方案卡或「事项」中为各任务选择「内置 Subagent」和模型。并行任务可选不同模型，执行中改选会在下一轮续聊或重试时生效。

在「设置 → 智能体」中管理支持事项的智能体，选择新对话的默认智能体并查看权限。安装、登录和更新步骤见[智能体设置指南](docs/work.md#设置智能体)。

参阅[事项使用指南](docs/work.md)，了解如何设置依赖、处理答复、返工和排查派发问题。只需临时委派一件事时，可在对话输入 `/subagent`。运行本机工具前请检查工作目录与权限。命令以当前系统用户的权限执行。

## 操作本机应用和浏览器

启动 Portal 后，在桌面对话中输入 `/computer use` 查看「本机操作」说明，或直接输入 `/computer use 告诉我 Chrome 当前标签页的标题。`。需要内置 Pi 子代理处理时，使用 `/subagent /computer use` 加任务。使用云电脑时，输入 `/cloud` 加任务。

请保持来源对话打开。本机操作跟随 Portal 的「标准访问」或「完全访问」权限。完全访问时跳过 Portal 审批。macOS 的本机操作已集成在 Portal 中。打开 Being「设置 → 权限 → 本机操作授权」，为 Being 开启「辅助功能」以读写控件。需要截图和预览时再开启「屏幕录制」。

macOS 开启「屏幕录制」后，对话右上角会实时预览目标窗口。实时画面仅在本机显示。独立指针标出操作位置，Being 不会因预览而置顶。点「查看应用」可切到正在操作的窗口。观察和操作默认还会向模型发送单张窗口截图。若想保留本机预览但不向模型发送截图，请在任务里说明“只读控件，不发截图”。密码和验证码由你在应用里输入。详见 [Portal Computer 使用与权限](docs/portal-computer-use.md)。

### 打开 beingdive 悬浮栏

在 macOS 或 Windows 桌面对话中，点击发送键旁的「打开 beingdive」图标。悬浮栏就绪后，客户端会自动隐藏，保留草稿和附件。切换客户端主题时，悬浮栏、权限设置和状态提示会同步更新配色。再次点击 beingdive 图标会唤回原悬浮栏。

悬浮栏在屏幕顶部居中打开，默认关闭麦克风。点击麦克风后可以边说边打字。每句语音识别完成后会立即执行，识别原文显示在输入框下方，不会改动文字草稿。按回车或点击发送箭头可单独提交文字。新指令会中断尚未完成的上一轮。文字和语音都复用当前 Being 的登录态，无需填写网关或密钥。

开启麦克风后，悬浮栏用内置的 Silero VAD 在本机检测人声。语音转写服务会收到语音和本次悬浮栏最近的对话，最多 8 条、合计 800 字，用于识别人名和上下文。不会附带主对话历史或未发送的草稿。点击方形停止按钮即可关闭麦克风，左侧的设置齿轮会重新显示。

点击齿轮可分别选择执行模型和规划模型。执行默认使用 `qwen4-cua-grpo`，规划默认使用 `qwen4-35b-a3b`。两个菜单都提供这两个模型和 `deepseek-v4.1-flash`。本机按账号和 Being 保存选择，升级后保留仍可用的选项。切换模型不会开启桌面控制。

任务状态和回复跟随悬浮栏移动，默认显示在输入栏下方，空间不足时移至上方。悬浮栏挡住点击目标时，会带着回复一起移开。遇到需要手动确认的步骤，自动操作会停止，悬浮栏会显示「需要你处理」及原因。点击回复正文或旁边的「×」只会收起这条回复。悬浮栏保持打开，可以继续说话或开始下一项任务。

点击输入栏最右侧的「×」即可退出 beingdive，返回客户端。如果本次接管过桌面，客户端只询问一次是否同步全部任务的目标和结果。中断或未经验证的任务显示「未确认完成」。

点「同步到 Being」会把预览文字作为一条消息发回原对话，不附加操作步骤、截图或日志。点「不同步」或关闭提示即可放弃。只聊天或未执行任务时不会询问。切换 Being、退出登录或退出客户端会关闭悬浮栏并放弃同步。

只有具备有效 Loom Token 的连接才会显示此按钮。CN 正式版通过 Home 自动连接时仅有中继凭据，因此不显示此按钮。使用文字或语音时，悬浮栏会用当前 Being 的 Token 访问[上游固定的执行与语音代理](https://github.com/wpyNJU/being-computer-use/blob/f37b8ad2f18cb4701b1306a9bf8204d920d48935/being_cu/config.py#L16-L18)（`101.132.86.87`）。自建服务用户请先确认该代理可以使用你的凭据。

桌面控制默认关闭。当前 Being 未开启桌面控制或缺少 macOS 系统权限时，打开 beingdive 会直接显示「连接与权限」。开启「允许查看屏幕并控制鼠标和键盘」并保存，或点「取消」继续使用文字和语音。权限齐全时会直接进入输入框。本机会按客户端配置、Home 账号和 Being 记住开关状态。要撤销当前 Being 的桌面控制权限，点击齿轮，关闭开关并保存即可。

在 macOS 上，beingdive 复用 **Being** 已有的「辅助功能」和「屏幕录制」权限。Being 还需要「输入监控」，仅用于检测是否按下 Esc。开启桌面控制并保存时，Being 会提示缺少哪些权限。请在「系统设置 → 隐私与安全性」中为 **Being** 补齐权限，重新打开 Being。如果开关尚未保存，请再次开启并保存。

打开悬浮栏和执行任务时，Being 只检查上述权限。使用相同签名身份的正式版通常无需重复授权。麦克风和语音输入仍由 beingdive 单独处理。Windows 上的桌面控制仍由 beingdive 直接执行。

开启桌面控制后，即使是普通提问也可能发送主屏截图。请先移开敏感信息。接管期间按 Esc 可停止当前任务和语音监听，保留已保存的开关设置。如需恢复已停止的任务，请明确告诉 beingdive 继续该任务。

## 其他功能

### 飞书机器人和个人账号

「个人账号已连接」仅表示已授权工具。私聊没有回复时，先看「飞书机器人」是否在线且已开启「私聊收发」。如果机器人已断开，在该页选择「接入已有应用」，使用原聊天对应的飞书应用重新接入。

等待管理员审批时，机器人尚未上线。保留现有绑定即可，发布后页面会自动更新。新版本审批期间，已发布的机器人仍可使用。复制身份验证指令后可以关闭弹窗，在指令有效期内发给机器人，返回机器人页面即可查看验证结果。

在「应用 → 飞书 · Bot 与 CLI」可以单独连接机器人或个人账号，也可以都连接。机器人保留私聊和群聊 @。选择「我的飞书账号」后，云端和本机都可以跳转到飞书创建应用，或手动输入已有自建应用的 App ID 和 App Secret。关闭创建窗口后，可继续同一笔申请或取消接入。应用创建成功后，请在一小时内开始个人授权。云端还可以复用已绑定机器人的应用凭据。各方式统一申请 200 项用户权限，包含代发、删除和导出。请在飞书确认个人授权。新建会预填模板，已有应用可复制模板后在飞书补充用户权限。连接后点「管理飞书应用权限」直达对应的飞书应用。解绑机器人后，复用该应用的个人连接会失效。已上架的飞书 Public OAuth 连接器保留独立入口。

- 云端托管由 Home 加密保存凭据，在使用工具时按需续期。电脑关机后也可从 Web 操作。
- 本地连接优先使用电脑上已有的 [lark-cli](https://github.com/larksuite/cli)。未找到时，桌面端会在你发起接入时下载并校验官方安装包，安装到 Being 的用户目录。可用 `FEISHU_CLI_BIN` 指定可执行文件的绝对路径。凭据由系统安全存储保护，只在这台电脑上使用和续期。使用时需登录 Home 并保持在线。更换设备前请先在本机断开连接。
- 在对话里可以让 Being 总结知识库文章、查询群消息、创建待办或删除单条日程。已获飞书授权且在个人 CLI 目录中的操作直接执行，Being 不再逐次询问。上传时需选择文件（最大 384 KiB），下载和导出默认上限为 32 MiB，本地和云端可分别配置 FEISHU_CLI_MAX_DOWNLOAD_MIB（1–128）。保存文件前，模型就可能收到文本片段。二进制文件仅返回元数据。断开连接不会删除飞书应用。
- 个人操作优先使用 CLI，云端和本地都可用时默认选云端。需要在本机运行或使用机器人身份时请明确说明。只有没连 CLI 时，Home 才使用已授权的飞书 Public OAuth。两者都没连时提示连接 CLI。权限不足、执行失败或结果未知时不会自动切换。
- 能私聊机器人的人可以使用你已连接的个人账号。开启「允许其他成员 @ 机器人」后，群成员也能通过 CLI 或 Public OAuth 以你的身份操作，结果可能发到群里。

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
| `pnpm run test:subagent-runtime --windows-restart` | 在 Windows 独立测试环境验证强杀、正常退出和重启后的进程回收与任务恢复 |
| `pnpm run test:all` | 默认构建 RC 测试包，验证正式包与 RC 的差异，并运行 Rust 测试和桌面回归，结果写入 `test-results/` |
| `pnpm run package` 或 `pnpm run make` | 生成可运行应用或分发包 |
| `pnpm run dev:web` | 启动[独立网页版](web/README.md) |

## 参与贡献

先看[代码结构和模块职责](docs/architecture.md#简体中文)。[贡献指南](CONTRIBUTING.md#简体中文)介绍如何反馈问题、运行本地检查，以及如何在未安装 Rust 的环境中验证两种 Web 发行包和插件 SDK。

## 许可与署名

Being、Grove 插件 SDK 和 [Heart Portal](https://github.com/d5z/heart-portal/blob/main/LICENSE) 均采用 [Apache-2.0 许可](LICENSE)。署名和历史许可见 [NOTICE](NOTICE) 和 [Heart Portal 的声明](https://github.com/d5z/heart-portal/blob/main/NOTICE)。插件命名、衍生版本和企业部署请参阅[品牌使用指南](BRAND_GUIDELINES.md#简体中文)。

随附组件保留各自的许可。[React Bits](desktop/renderer/shared/components/react-bits-stack/LICENSE.md) 和 [Animate UI](desktop/renderer/shared/components/animate-ui.LICENSE.md) 的 Commons Clause 对组件本身的再分发有限制。另见 [Lucide 图标](desktop/renderer/shared/icons/lucide.LICENSE)和[字体许可](desktop/renderer/chat/assets/fonts/OFL.txt)。

感谢 [Loom](https://github.com/baiye0/loom-local)、[Heart Portal](https://github.com/d5z/heart-portal)、[Beings Town](https://beings.town/)、[Town Client SDK](https://github.com/jeremyliu16/beings-town-client-sdk) 和 [BeingDesktop](https://github.com/GuangCZ/BeingDesktop)。
