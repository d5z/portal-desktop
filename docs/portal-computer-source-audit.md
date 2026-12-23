# Portal Computer 源码迁移核对

核对基准为 [stablyai/orca 的 bbdbc970](https://github.com/stablyai/orca/tree/bbdbc970626080e94e8c5332c028e32d25f36dd1)。对照时直接读取 [CLI 命令](https://github.com/stablyai/orca/blob/bbdbc970626080e94e8c5332c028e32d25f36dd1/src/cli/computer/computer.ts)、[RPC 方法](https://github.com/stablyai/orca/blob/bbdbc970626080e94e8c5332c028e32d25f36dd1/src/main/runtime/rpc/methods/computer/computer.ts)、[参数校验](https://github.com/stablyai/orca/blob/bbdbc970626080e94e8c5332c028e32d25f36dd1/src/shared/rpc-contract/computer/computer-schemas-params.ts)和原生驱动源码。针对该提交的 16 个 CLI 命令和 16 个 RPC 方法，检查了 macOS 上的 [Portal 注册表](../desktop/main/computer/operations.ts)、帮助与示例参数。两套清单有重叠。上游 CLI 自行实现 wait，RPC 另有独立的权限状态查询。命令对应只能说明入口覆盖，下面逐项注明实测范围。

## 如何复核

[工具契约测试](../tests/computer/portal-contract.test.ts)默认分别生成三个平台的真实操作目录，校验主对话和子代理的可见范围、每条帮助示例、子树参数和前台恢复权限。给出独立的参考源码目录后，测试解析上游 TypeScript 语法树，展开命令选项和继承的 RPC 参数，逐条对照 macOS 注册表。新命令或未知字段会让测试失败。测试不加载上游 TypeScript 模块。参数能映射不代表每种桌面环境都能执行。

[原生对照](../tests/packaging/portal-computer-native-parity.mjs)只在 macOS 开发机按需运行。在临时 Swift 包中使用本地 Portal 驱动和参考仓库的九份测试，替换模块导入并提供类型别名，保留原始断言。此前的迁移基线有 32 项通过，涉及按键、滚动、后台输入、窗口可见性、台前调度、行选择和开关状态。改用定向输入后未重跑该外部套件，本轮指针行为以客户端实测为准。另五项测试专门针对上游套接字请求、代理签名和挂断监控。Portal 使用已签名的父进程和子进程私有管道，另测注册、调用身份、取消和打包签名。

以下命令只在受信开发环境中运行。将 `COMPUTER_REFERENCE_ROOT` 指向以上提交的独立检出。默认构建、分发和运行都不读取该目录。

```sh
export COMPUTER_REFERENCE_ROOT=/path/to/reference-checkout
pnpm exec vitest run tests/computer/portal-contract.test.ts tests/capabilities/computer.test.ts
node tests/packaging/portal-computer-native-parity.mjs
node --test tests/computer/*.test.mjs
```

### 调用参数如何对应

| 上游参数 | Portal 处理 |
| --- | --- |
| session、worktree | 不作为模型输入。按受信的 Being、连接、会话和任务绑定 |
| app、windowId、windowIndex | 观察时用 app、window_id 或 window_index。动作只接受同一目标的 snapshot_id |
| rootElementIndex、elementIndex、query、maxElements | element、query、max_elements。子树需 snapshot_id，回复核对 rootElement，offset 用于续读 |
| noScreenshot、screenshotFormat、screenshotScale、screenshotMaxEdge | screenshot 反向表达工具是否返回截图，不控制 macOS 本机实时预览。其余为 screenshot_format、screenshot_scale、screenshot_max_edge |
| restoreWindow、activate、treeDiff | foreground、activate、changes_only。macOS 普通调用省略前两项，应用无可读窗口时请求重开仍需执行权限 |
| clickCount、mouseButton、modifiers、from/to、坐标、滚动 | count、mouse_button、modifiers、from_element 和 to_element，或同一窗口内两组坐标。滚动保留方向和页数 |
| key、allowSystemShortcut、text、value、stdin | key、allow_system_shortcut、text、value。输入走 Portal 结构化字段，允许把值清空。高风险按键须用户明确指定 |
| id、skipGranted | permission、skip_granted。屏幕授权名称为 screenRecording，单独读取状态用 status |
| wait 的 text、enabled、window-title、timeout | condition、query、timeout_ms。等待只读，不截图，不重复审批 |

## Portal 源码位置

通过 `git submodule update --init --recursive` 在新检出中准备 Portal。以下 Portal 源码路径相对 `heart-portal/portal/`，也适用于 `HEART_PORTAL_SOURCE` 指向的独立源码树。构建入口在 `build.rs`，驱动模式入口在 `src/main.rs`，窗口实时预览在 `src/computer/macos/WindowPreview.swift`。

## 独立运行

`/computer use` → `portal_computer` → Portal 工具桥（`src/tools/client.rs`） → [桌面主进程](../desktop/main/computer/capability.ts) → [平台适配](../desktop/main/computer/native.ts) → Portal 原生驱动（`src/computer/macos/Host.swift`）。内置 Pi 从任务工具桥（`src/subagent/tool_bridge.rs`）获得相同能力。模型无法提供受信连接、会话和任务身份。主进程按 Portal 权限审批，工具请求和结果经本地管道传递。

- macOS 将 Swift 驱动静态链接进 Portal，使用随包的 `heart-portal` 和私有管道协议。设置页和工具都由 Being 主进程请求系统权限。Windows、Linux 随包脚本也使用同一协议。没有接入上游 CLI、应用、服务、套接字、云账号、团队策略或技能安装器。上游参考代码无需存在于构建机或用户电脑。移植部分保留 [MIT 归属](../NOTICE)。
- [打包核验](../tests/packaging/portal-computer-standalone.mjs)会查看应用资源和 ASAR 内路径，扫描主进程、preload、Portal 中的上游运行时标识，检查 Portal 签名、协议和动态链接，并确认没有独立的本机操作应用。独立运行另由以下真实桌面测试验证。

## macOS 功能逐项

[上游原生实现](https://github.com/stablyai/orca/blob/bbdbc970626080e94e8c5332c028e32d25f36dd1/native/computer-use-macos/Sources/OrcaComputerUseMacOS/main.swift)对应 Portal 会话、控件树和动作派发（`src/computer/macos/DesktopSession.swift`）、窗口事件（`src/computer/macos/WindowInput.swift`）、文本输入（`src/computer/macos/TextInput.swift`）与截图编码（`src/computer/macos/ScreenshotEncoding.swift`）。表中 RPC 和 Portal 名称省略 `computer.`。

| 上游 CLI | 上游 RPC | Portal | 已核对的行为与证据 |
| --- | --- | --- | --- |
| capabilities | capabilities | status | 真实包返回驱动能力、授权状态、锁屏状态和下一项缺失授权 |
| permissions | permissions、permissionsStatus | permissions、status | 设置中两次读取真实授权状态。申请分支用替身验证，没有重置或改动系统授权 |
| list-apps | listApps | apps | 通过已授权父进程列出运行中应用。禁止控制客户端自身和受保护应用 |
| launch-app | launchApp | launch | 实测已运行的测试应用返回同一 PID，保留其他窗口的快照。原生 AppKit 测试还覆盖隐藏窗口恢复和单次重开，未覆盖所有应用的冷启动。模型不能用 `launch` 强制激活应用 |
| list-windows | listWindows | windows | 真实双窗口按 ID 与序号选择，返回位置、屏幕和层级。观察另一窗口后原窗口仍可操作。关闭目标窗口不会改拍别的窗口 |
| get-app-state | getAppState | observe、screenshot | 原生窗口与 Chrome 读树，跨 200 行和 1,200 项查找、父节点和子树、窗口恢复、JPEG/PNG、尺寸、遍历上限和缩放。隔离 Chrome 核对链接目标搜索，去除凭据、查询和片段 |
| wait | CLI 轮询 | wait | 工具桥等待输入框可用。超时、标题、跨页禁用与单次审批有测试覆盖 |
| click | click | click | 实测编号、页面外控件的窗口内坐标、右键前台限制和中键。修饰键、连击保留原生路径 |
| perform-secondary-action | performSecondaryAction | action | 真实控件按返回的 AXPress 调用，未列出的动作拒绝执行 |
| set-value | setValue | set-value | 真实输入框写入并读回，过期快照拒绝。替身验证值不符返回 verification_failed |
| type-text | typeText | type、focus | 真实 AppKit 指定选区，独立 Chrome 网页编辑器经焦点切换后收到中文输入事件，草稿只出现一次 |
| press-key | pressKey | key | 真实窗口发送方向键，单键与组合键分别校验 |
| hotkey | hotkey | hotkey | 真实输入框全选后替换。系统组合键保护和显式授权用替身验证 |
| paste-text | pasteText | paste | 实测直接替换选区。临时剪贴板回退需显式允许，未操作用户剪贴板验证 |
| scroll | scroll | scroll | 真实目标窗口接收滚动事件，支持元素、坐标、方向和页数 |
| drag | drag | drag | 真实窗口验证拖动完成。元素端点和坐标必须都在目标窗口内 |

主要测试为 [真实原生窗口](../tests/packaging/portal-computer-native-electron.cjs)、[临时 Chrome](../tests/packaging/portal-computer-browser-electron.cjs)、[主对话桥接](../tests/chat/client-context-electron.mjs)、[审批与设置](../tests/chat/approval-dialog-electron.mjs)、[权限与快照回归](../tests/capabilities/computer.test.ts)和[子代理](../tests/subagent/subagent-computer.mjs)。子代理使用真实 Portal 和 Pi，窗口、审批和视觉模型为替身。主对话测试用本地中继。自动化测试未连接生产模型或个人飞书账号。另经授权用开发版宿主和本地 Portal 手动验证过后台飞书，单次前台观察恢复了同一进程的可读窗口，确认控件树可读。未截图、查询联系人或执行输入。

## 有意保留的差异与未验证项

- macOS 默认后台操作。只在投递前确认菜单、对话框或原生事件需要焦点时，Portal 才按已有权限自动切到同一目标。模型不能强制提起已指定的窗口。仅应用无可读窗口且没有窗口或快照约束时，`computer.observe` 或 `computer.screenshot` 可用 `app` 和 `foreground:true` 请求重开一次。
- macOS 的前台和后台输入都使用控件动作或定向事件。Portal 移除了前台全局鼠标投递和光标复位路径。原生测试窗口在收到点击、滚动、拖动时同时检查系统鼠标位置。应用可能拒收定向事件，尤其是自绘控件和拖动操作。
- `ActionPointer.swift` 在操作点可见时绘制[不接收鼠标事件的面板](https://developer.apple.com/documentation/appkit/nswindow/ignoresmouseevents)。`WindowPreview.swift` 通过独立预览管道发送指针标记，接收用户发起的「查看应用」请求。该请求只引用当前预览编号，不接受渲染层指定的进程或窗口。
- 审批由 Portal 控制。打包客户端通过本地对话流和独立的 macOS 测试窗口验证了本轮授权、跨轮重置和从当前卡切换完全访问。真实 Portal 与 Pi 通过模拟窗口和审批验证子代理同一任务内的观察与点击共用授权。没有可唯一识别的活动轮次时，主对话不提供本轮授权。
- 客户端会在对话右上角显示窗口预览，范围限当前轮次或子代理任务。macOS 获得录屏权限后，已选定的目标窗口可在 `screenshot:false` 时继续实时预览。实时画面仅在本机显示，已实测拒绝错误窗口归属、窗口变化后更新和关闭管道后停止。Windows 与 Linux 显示工具返回的最近一张截图。
- Portal 接收结构化参数，使用 `snapshot_id` 绑定窗口。工作树与外部会话选择器替换为经认证的 Being、对话和任务。控件以结构化行和索引返回。动作默认允许差分，删除和基线用 `removedIndexes`、`baseSnapshotId` 表示。协议支持 `changes_only:false`。详见[调用示例与排错](portal-computer-use.md)。
- macOS 观察及动作默认请求 JPEG，也可选 PNG。通过 MCP 图片块传递，默认单图最多 135,000 字节。指定截图比例或最大边长时上限为 900,000 字节，实时预览预算保持独立。Pi 连续四张模拟图验证了长中文文本与最新高清图共存，超出预算时先淘汰旧图。不会按上游 CLI 写入截图缓存。后台输入依赖系统符号和目标应用响应。不会自动重放结果不明的操作。
- 设置中的权限卡取代上游的独立授权窗口与安装流程。系统授权由用户决定，不执行上游的系统权限重置。新加的前台观察也受 Portal 执行开关约束。

macOS 上的父进程测试先验证普通 Node 进程无权读取或操作窗口，再用开发版 Electron 启动 Portal。GitHub 托管的桌面测试和候选版构建会检查 `node_modules` 中的 Electron.app，必要时为这份测试宿主做本地签名。测试仍须通过 Portal 的父进程校验。此步骤不改动打包后的 Being.app 或 Portal。

## Windows 与 Linux 逐项差异

对照 [Windows 上游驱动](https://github.com/stablyai/orca/blob/bbdbc970626080e94e8c5332c028e32d25f36dd1/native/computer-use-windows/runtime.ps1)和[客户端 Windows 驱动](../scripts/portal-computer/windows.ps1)、[Linux 上游驱动](https://github.com/stablyai/orca/blob/bbdbc970626080e94e8c5332c028e32d25f36dd1/native/computer-use-linux/runtime.py)和[客户端 Linux 驱动](../scripts/portal-computer/linux.py)。Windows 的[实机测试](../tests/computer/windows-native.test.mjs)使用独立 WinForms 窗口和本地 Chromium 页面，覆盖遮挡、最小化恢复、富文本输入与焦点变化。Linux 测试使用 AT-SPI、X11 和剪贴板替身，未在 Linux 桌面实机验收。测试使用的 PowerShell 不随包安装。

窗口恢复另参考 [Orca 的 Windows 激活流程](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/native/computer-use-windows/runtime.ps1#L941-L970)。首次激活未成功时，仅对最大化窗口重新应用最大化状态，避免调整贴靠窗口的大小。再次请求前台后仍须核对窗口句柄。只重试激活，不重放输入。每次观察从已核对的根节点遍历 UI Automation 原始树，跳过密码子树，只在本次读取中缓存节点属性。执行动作时重新核对控件归属、状态和焦点。

| 上游 CLI | Windows | Linux |
| --- | --- | --- |
| capabilities、permissions | 查询 UI Automation 和窗口捕获能力，无 macOS 授权申请 | 查询 AT-SPI 与 X11 能力，无 macOS 授权申请 |
| list-apps、list-windows | 检查进程、窗口、所属关系和标准对话框，排除受保护应用 | 通过 AT-SPI 枚举应用和窗口，返回焦点及可见性 |
| launch-app | 已安装且签名有效的应用，复用实例、跟踪启动移交、回报前后台状态。仅显式激活时恢复已有窗口。通过 Windows 应用目录或 App Paths 解析启动入口。启动器与安装目录下的同名客户端需由同一证书签名。唤起后核对原进程与窗口 | 上游和 Portal 都未提供启动 |
| get-app-state | UI Automation，PrintWindow 单窗口 JPEG/PNG、缩放和边长。可请求恢复最小化窗口 | AT-SPI，X11 的 XComposite 单窗口 JPEG/PNG、缩放和边长。X11 恢复前台需授权 |
| wait | 主进程按条件轮询，无截图 | 同左 |
| click、perform-secondary-action | 控件动作与定向点击。检查目标归属、进程完整性和窗口响应 | 优先使用控件动作和选择，指针输入依赖 X11 |
| set-value、type-text、paste-text | 通过 UI Automation 或原生编辑控件读写并核对值，自绘控件和浏览器焦点可能受限 | 通过可编辑控件写入。部分 X11 控件可在显式授权且聚焦后临时使用文本剪贴板 |
| press-key、hotkey | 定向按键和控件快捷键，不向系统注入全局事件 | 控件动作与已聚焦窗口的 X11 按键，受可用键盘布局限制 |
| scroll、drag | 控件滚动和窗口内拖动 | AT-SPI 后台滚动，指针操作和拖动依赖已聚焦的 X11 窗口 |

三个驱动都按窗口缓存最近一次观察，最多 32 份，有效期两分钟。查询结果提供父级和祖先线索，祖先引用可以用来读取子树，执行控件动作需要当前页可见的编号。Windows 的标准文件对话框需独立选择和校验归属，不能把原窗口的输入授权移交给另一进程。Linux 不改全局键盘映射，不使用全屏或桌面区域裁剪。Wayland 下仍可通过 AT-SPI 读取并使用应用暴露的动作，缺少独立窗口截图及 X11 合成输入。macOS 13 的备用截图路径和多显示器布局尚未在对应硬件上验证。
