# Being 桌面客户端更新过渡

[版本映射](../desktop/github-migration.json)仅用于最后一次 GitHub 更新。GitHub 标签 `v0.1.22` 指向候选版 `0.1.22-rc.4`。接口里的 `v0.1.22` 只代表真正的正式版，不能用这个标签向接口登记候选版。

| 已安装版本 | 检查入口 | 更新服务应提供的版本和文件 |
| --- | --- | --- |
| 通过 GitHub 检查的 0.1.21 及更早版本 | GitHub Releases latest | 数字标签 `v0.1.22`、`portal-desktop-0.1.22-…` 和同一份发布中的 `SHA256SUMS.txt` |
| 0.1.22 RC 1 至 RC 3 | 桌面接口，`channel=rc` | 固定返回 `v0.1.22-rc.4`，使用 `portal-desktop-0.1.22-rc.4-…` |
| 0.1.22 RC 4 及后续 RC | 桌面接口，`channel=rc` | 更高的 RC，使用对应版本的 `Being-…` |
| 正式版 0.1.22 及以后、Beta | 桌面接口，分别为 `stable`、`beta` | 仅返回同通道更高的版本 |

## 当前发布流程

[桌面发布](../CONTRIBUTING.md#desktop-releases--桌面发布)使用 GitHub 源码标签和 GitLab 的独立构建流水线。新版本通过服务端接口更新。CN 首版在 GitHub 打 `cn-v0.1.22`，在 CN 登记 `v0.1.22`，客户端显示 `0.1.22`。请保留原 `v0.1.22`，不要移动或删除它。

| 渠道 | GitHub 标签 | 更新和下载接口前缀 |
| --- | --- | --- |
| CN 正式版 | `cn-vX.Y.Z` | `https://api.meetbeing.cn/api/v1/desktop/` |
| PRE 候选版和测试版 | `vX.Y.Z-rc.N`、`vX.Y.Z-beta.N` | `https://beings.town/api/v1/desktop/` |

## 仅限历史 RC 4 迁移

1. 使用[发布工作流](../.github/workflows/release.yml)生成三个平台的包。macOS 保留 Developer ID 签名。本次 Windows 使用未签名的原始构建。指定审核账号在标签 `v0.1.22` 上运行[完成发布工作流](../.github/workflows/publish-existing.yml)，填写成功的构建编号，勾选 `unsigned_rc4`，留空 `windows_digest`。工作流复核来源和上传文件摘要后发布 Latest。GitHub 保留数字文件名的兼容下载，正常下载链接使用 Being。后续版本只通过桌面接口发布。
2. 将工作流产物 `desktop-api-v0.1.22-rc.4` 中的三个兼容文件登记到接口的 RC 4 版本。macOS 使用 `portal-desktop-0.1.22-rc.4-macos-{arm64,x64}.zip`，Windows 使用 `portal-desktop-0.1.22-rc.4-windows-x64-Setup.exe`。大小取对应文件的实际字节数，SHA-256 取该目录的校验清单。工作流只生成接口用的文件，不会修改线上服务。
3. 在发布后续 RC 前，在服务端按 `current_version` 保留 RC 1 至 RC 3 的过渡规则。旧版只接受旧文件名，不能直接跳过 RC 4。旧 RC 即使请求 `stable` 也应返回 `update_available: false`，避免切换通道。没有符合条件的版本时，同样返回无更新。
4. 核对 `GET /api/v1/desktop/updates?platform=darwin&arch=arm64&current_version=0.1.22-rc.3&channel=rc`，再分别替换为 Intel Mac 和 Windows x64。检查返回的版本、通道、文件名、大小、校验和和下载地址。用 RC 4 重查应看不到自身。用正式版重查不应收到 RC。PRE 客户端下载地址必须为 `https://beings.town/api/v1/desktop/releases/{tag}/assets/{asset_id}/download`。

公开发布成功后，工作流将 GitHub 正文与六个 Being 下载链接写入 [Changelog](https://beings.town/changelog)，版本为 `v0.1.22-rc.4`。如果只上传日志失败，重跑失败的 changelog 作业即可。此操作不登记桌面更新接口的候选版本。

## 安装与恢复

下载进度只表示已收到的字节数。下载、校验或准备安装失败后，从菜单重新下载。若安装助手在交接前失败，客户端恢复原服务，保留已校验的安装包，可再次点击“安装更新”。取消下载不计为失败。

重启时，主进程从 `client-install.json` 读取目标版本，将它与当前 Electron 进程的 `app.getVersion()` 和构建时写入的 RC、Beta 后缀组成的完整版本逐字比较。记录里的 `from` 沿用数字格式，兼容旧版客户端。只有完整版本匹配才能确认已运行目标版。若版本不符，启动提示、更新菜单和诊断会显示实际版本与目标版本。此时可从菜单检查更新，按当前渠道重新下载并安装。安装助手的完成记录、安装包校验和 Portal 同步结果都不能单独证明已运行目标版本。

客户端版本核对在联网前完成。Portal 回退、暂停或稍后恢复时，分别查看客户端更新和 Portal 的诊断。连接检查失败时保留待恢复的服务记录。没有待恢复的服务时，清除交接记录后仍可在本次运行的诊断中查看版本核对结果。

Windows 手动安装保留旧客户端识别的数字参数 `--prepare-installer`，另用 `--installer-release` 传递安装包的完整目标版本。接收端校验发布渠道和基础版本。旧版交接记录只有数字目标时，不能据此确认已运行同一基础版本的预览版。

macOS 的兼容 ZIP 由同一份 Being.app 单独签名，保留旧更新器检查的内部可执行文件名。普通 DMG 和 ZIP 使用 Being。旧客户端原位替换后，菜单与窗口立即显示 Being。下次安装新版时，默认的 Portal Desktop.app 才改为 Being.app。若已有同名应用或用户改过目录名，则仍原位更新。新应用启动失败时恢复原有路径。

Windows 安装程序沿用原有 GUID。覆盖旧安装时，保留用户对快捷方式的取舍，将原来指向本次安装的登录启动项改为 `Being.exe`，并额外提供旧更新器调用的 `portal-desktop.exe` 入口。新装与后续更新只保留 `Being.exe`。两端沿用原有用户目录、凭据和签名身份。

Windows 任务栏可能保留原快捷方式的副本。安装版启动和系统主题变化时，客户端检查已固定的 Portal Desktop 和 Being 快捷方式。仅当应用标识和安装目录都匹配时，才将旧入口更新为同目录的 `Being.exe` 并同步图标。客户端不会新增固定项。验证时先固定旧版，再升级并从任务栏重新启动，检查浅色、深色主题下的图标和下次更新后的启动路径。

## 下载进度验收

运行 `pnpm test tests/updates` 和 `node tests/updates/update-progress.mjs`。首块到达前显示准备状态。若首块占 30%，应立即显示 30 和 108° 进度环。若已接收的数据不足 1%，应显示 `<1`。后续分块按 200 毫秒合并上报，传输暂停时仍应更新到最后收到的字节数。取消或失败后重试，进度从本次下载重新计算。收齐字节后进入校验和准备阶段，完成后才显示安装按钮。

## 本地数据验收

从 Portal Desktop 0.1.21 升级到 Being 时，Electron 内部名称仍为 `portal-desktop`。旧版本默认使用 `appData/portal-desktop`，仅当连接文件只在 `appData/Beings` 中时沿用后者。更名不会创建 `appData/Being`。会话列表和 Chromium 历史缓存共用[选中的数据目录](work-storage.md#先定位目录)。

分别从这两个目录原地升级，检查已登录状态下的凭据、主对话 ID 和自建会话，再退出登录并重启，核对目录未变。还要验证升级前已经退出登录的情况。用同一账号重新登录后检查原会话和历史。若两个目录都已有数据，保留原件，手动恢复前分别备份并核对账号、Being、环境和历史版本。启动过程不自动合并两份数据。

运行 `pnpm test tests/app/client-profile.test.ts tests/app/main-startup.test.ts tests/portal/portal-startup-notice.test.ts tests/updates` 检查目录选择、存储身份和更新流程。运行 `pnpm run build:chat` 后，用 `node tests/updates/update-recovery-electron.mjs` 检查旧版恢复、下载中断、校验失败、交接与重试后的运行版本，加 `--windowed-en` 复测英文界面。脚本使用临时 Electron 应用和独立档案，模拟更新服务与安装器交接。用 `node tests/updates/update-progress.mjs` 检查菜单中的提示和重试操作。

## 重验历史包

新标签使用 GitLab 的 `MODE=check` 验包。GitHub [历史发布工作流](../.github/workflows/release.yml)仅用于复查旧包，`source_run` 需要填写原标签推送且预检通过的运行编号。默认重建原提交。选择 `main` 并勾选 `build_main_rc` 可以按原 RC 版本测试最新代码，不移动标签或发布更新。
