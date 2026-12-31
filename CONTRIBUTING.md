# Contributing / 参与贡献

[English](#english) · [简体中文](#简体中文)

## English

A reproducible issue, a documentation fix or a small plugin example is a good first contribution. You can write in English or Chinese.

### Reproduce a problem

Include the client version, OS and architecture, steps, expected result and what happened. For Web, include the browser and deployment mode. Replace Loom links, tokens, private messages and local paths with examples before sharing screenshots or logs. Report [security vulnerabilities](SECURITY.md) privately.

### Make a change

Use the Node.js and pnpm versions specified in [package.json](package.json). Start with the [quick checks](#checks), [desktop setup](README.md#run-from-source) or [plugin SDK](plugins/sdk/README.md).

- Use the [architecture guide](docs/architecture.md#english) to locate the feature and follow the [development guidelines](AGENTS.md). For desktop code changes, run `pnpm run check` and `pnpm test`, then verify the affected flow.
- Use the [pull request template](.github/pull_request_template.md) to describe the problem, user-visible changes and compatibility impact. Include a regression test or verification steps. Report results, skipped checks and any test doubles. Keep credentials and signing certificates out of commits.
- Preserve upstream notices when importing code or assets. See the [checks](#checks) and [brand guidelines](BRAND_GUIDELINES.md#english). Contributions submitted for inclusion follow [Apache-2.0, section 5](LICENSE) unless explicitly stated otherwise or covered by a separate agreement.

Run `pnpm run format` to apply the [shared format](.prettierrc.json) to desktop and Web sources. Use type-only imports for types. The [lint rules](eslint.config.mjs) disallow explicit `any` in Chat, shared protocols and preload. Handle promises in the chat runtime and history modules, shared protocols and preload. Use `void` only for intentional background work that handles its own failures.

To refresh the Desktop and Web icons, collect these Figma exports in a single directory outside the repository.

1. Save the [Brand master components](https://www.figma.com/design/MCwmD8LvKmPAfIW2Y1PW0p/Being-Common-Components?node-id=302-227) as `app.svg` and `mark.svg` using **Export** or **Copy as SVG**.
2. Select the [Icon Library](https://www.figma.com/design/MCwmD8LvKmPAfIW2Y1PW0p/Being-Common-Components?node-id=312-227) and use **File → Export** at 1×. Extract into `platforms/` with the platform directories intact (10 Windows, 7 macOS, 11 iOS and 6 Android PNGs).
3. In Dev Mode, use **Assets → Icons → Icon download settings** for the dark Mark and the light Mark inside App Icon. Export each at PNG widths 16, 18, 20, 24, 32, 36, 40, 48, 64, 96, 128, 256 and 1024 px. Extract into `black/` and `white/` respectively. Restore the previous download settings.

Run `pnpm run build:icons "<directory>"` on macOS. The script keeps Web and installer exports at their original sizes. It centers macOS app icons at 824/1024 of the canvas and scales the nearest Mark export to fill about 95% of the menu bar, tray and taskbar icon width. Update the favicon version in both Web entry points. Use Android legacy launcher exports with `purpose: any`. Only declare `maskable` when the designer supplies dedicated artwork that fits the [safe zone](https://www.w3.org/TR/appmanifest/#icon-masks).

### Localizing the client

Add all bundled languages (currently English and Simplified Chinese) to one entry in the [dictionary for the owning layer](docs/architecture.md#localization). Declare new namespaces in that dictionary’s `LocaleNamespaceMap` augmentation. Import its typed `t` function and translate the whole message, including accessible names. Use named values such as `t('downloadFileName', { name })` so each language can order them naturally. Pass translated labels to shared controls. Keep identifiers, protocol values, user content and stored history independent of translations.

Run `pnpm test tests/i18n.test.ts` to check for missing bundled translations, unused keys, mismatched placeholders, inline Chinese copy and hardcoded JSX labels. For a protocol literal or legacy alias that must remain unchanged, explain the reason in a preceding `// i18n-ignore:` comment. Use `// i18n-data:` on the declaration of input aliases or other language data. Apply it to a whole file only when the file contains exclusively such data.

## 简体中文

可以从补充复现步骤、修正文档或提供插件示例开始。中文和英文都可以。

### 反馈问题

请提供客户端版本、系统与处理器架构、复现步骤、预期和实际结果。网页版请附浏览器和部署方式。分享日志或截图前，用示例替换 Loom 链接、令牌、私人消息和本机路径。[安全漏洞](SECURITY.md)请私下报告。

### 提交改动

请按 [package.json](package.json) 中的要求选择 Node.js 和 pnpm 版本。可从[快速检查](#checks)开始，桌面开发参考[源码运行说明](README_CN.md#从源码运行)，插件开发参考 [SDK](plugins/sdk/README.md)。

- 从[架构指南](docs/architecture.md#简体中文)找到所属功能，遵循[开发约定](AGENTS.md)。修改桌面代码后，先运行 `pnpm run check` 和 `pnpm test`，再验证受影响的流程。
- 按 [PR 模板](.github/pull_request_template.md)说明问题、用户可见的变化和兼容性影响。提供回归测试或验证步骤，注明结果、跳过的检查和使用的测试替身。请勿提交凭据或签名证书。
- 引入外部代码或素材时保留来源和许可声明。请参阅[检查清单](#checks)和[品牌使用指南](BRAND_GUIDELINES.md#简体中文)。除非另有明确声明或单独协议，提交给项目合入的贡献适用 [Apache-2.0 第 5 条](LICENSE)。

运行 `pnpm run format` 按[统一配置](.prettierrc.json)格式化桌面和 Web 源码，类型使用 `import type` 或行内 `type`。[静态检查](eslint.config.mjs)禁止在聊天模块、共享协议和 preload 使用显式 `any`。聊天运行时与历史模块、共享协议和 preload 还会检查未处理的 Promise。只有自行处理失败的后台任务才用 `void` 标识。

更新 Desktop 和 Web 图标时，在仓库外建一个目录，收集以下 Figma 原件。

1. 在[品牌原稿](https://www.figma.com/design/MCwmD8LvKmPAfIW2Y1PW0p/Being-Common-Components?node-id=302-227)中用 **Export** 或 **Copy as SVG** 将两个主组件分别保存为 `app.svg` 和 `mark.svg`。
2. 选中[图标库](https://www.figma.com/design/MCwmD8LvKmPAfIW2Y1PW0p/Being-Common-Components?node-id=312-227)，通过 **File → Export** 按 1× 导出，解压到 `platforms/` 并保留平台目录（Windows 10 张、macOS 7 张、iOS 11 张、Android 6 张 PNG）。
3. 在 Dev Mode 选中深色 Mark 和 App Icon 内的浅色 Mark，通过 **Assets → Icons → Icon download settings** 分别按 16、18、20、24、32、36、40、48、64、96、128、256、1024 像素宽度导出 PNG，解压到 `black/` 和 `white/`。完成后恢复原下载设置。

在 macOS 运行 `pnpm run build:icons "<目录>"`，Web 和安装程序保留原尺寸。脚本将 macOS 应用图标居中缩至画布的 824/1024，并用最接近目标尺寸的 Mark 生成菜单栏、托盘和任务栏图标，图案占宽约 95%。同步更新 Web 两个入口的 favicon 版本号。Android 普通启动图标使用 `purpose: any`，仅当设计师提供符合[安全区](https://www.w3.org/TR/appmanifest/#icon-masks)要求的专用图标时才声明 `maskable`。

### 客户端国际化

在[所属模块的词典](docs/architecture.md#localization)里为同一个键填写所有随包语言（当前为 `en` 和 `zh`）。新命名空间在词典内扩展 `LocaleNamespaceMap` 声明，使用方从该文件导入有类型约束的 `t`。界面文案和无障碍名称都按完整句子翻译，用 `t('downloadFileName', { name })` 这样的具名参数让译文自行安排语序。把翻译好的标签传给通用控件。业务标识、协议字段、用户内容和已保存的历史记录保持原样。

`pnpm test tests/i18n.test.ts` 检查随包词典覆盖范围、未引用的词典键、占位符不一致、内联中文和写死的 JSX 标签。必须保留的协议字面量或历史别名在上一行用 `// i18n-ignore:` 说明原因。输入别名等语言数据在对应变量声明前标注 `// i18n-data:`。仅当整个文件都属于这类数据时才使用文件级标注。

## Checks

If you previously used npm in this checkout, move the root `node_modules` directory outside the project before installing with pnpm. Leftover packages can cause Electron Forge to exit before it shows any progress.

如果这个工作目录曾用 npm 安装依赖，请先将根目录的 `node_modules` 移出项目，再用 pnpm 安装。残留依赖可能导致 Electron Forge 在显示进度前退出。

Run the [Web and SDK checks](.github/workflows/checks.yml) from the repository root. They require no Rust toolchain, signing credentials or Electron binary. For desktop development, run `pnpm install --frozen-lockfile` again with `ELECTRON_SKIP_BINARY_DOWNLOAD` unset.

在仓库根目录运行以下 [Web 和 SDK 检查](.github/workflows/checks.yml)，无需安装 Rust、配置签名凭据或下载 Electron 二进制文件。切换到桌面开发时，取消设置 `ELECTRON_SKIP_BINARY_DOWNLOAD`，再运行 `pnpm install --frozen-lockfile`。

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
pnpm run check
pnpm test tests/web tests/repository.test.ts
pnpm run test:distribution
```

Choose additional checks based on the files and behavior your change affects. For documentation changes, verify local links, commands and test paths with `pnpm test tests/repository.test.ts`.

根据改动涉及的文件和功能选择补充检查。修改文档后，用 `pnpm test tests/repository.test.ts` 核对本地链接、脚本名称和测试路径。

| Change / 改动 | Local checks / 本地检查 |
| --- | --- |
| Desktop code / 桌面代码 | `pnpm run check`, `pnpm test` |
| Release environments / 桌面包环境 | `pnpm run build:chat`, `node tests/app/desktop-environments-electron.mjs` (stable and RC, isolated profiles and mock services / 正式版与 RC，独立档案和模拟服务) |
| CN package / CN 成品 | `node tests/app/cn-package-electron.mjs` (packaged stable app, mock keychain / 正式版安装包，模拟钥匙串) |
| Desktop updates / 客户端更新 | `pnpm test tests/updates`, `node tests/updates/update-progress.mjs` |
| Desktop feedback / 桌面问题反馈 | `pnpm test tests/home/feedback.test.ts tests/chat/composer-commands.test.ts tests/app/desktop-environment.test.ts`, `pnpm run build:chat`, `node tests/home/feedback-electron.mjs`, `node tests/home/feedback-electron.mjs --rc`, `node tests/home/feedback-electron.mjs --cn`, `node tests/app/logs-electron.mjs` (real ZIP collection with fixture logs, simulated Being, Home and object storage, no tickets created / 使用测试日志实际打包，模拟 Being、Home 和对象存储，不创建真实工单) |
| Home cloud data / Home 云端数据 | `pnpm test tests/home/privacy.test.ts`, `node tests/home/privacy-electron.mjs` (isolated Home fixture / 使用隔离的模拟服务) |
| Languages / 语言切换 | `pnpm test tests/i18n.test.ts`, `pnpm run test:web-styles`, `node tests/plugins/dsh-lifecycle.mjs`, `node tests/work/work-electron.mjs --work-i18n`. After packaging / 桌面打包后运行 `node tests/app/language-electron.mjs`, `node tests/chat/desktop-stream-electron.mjs`, `node tests/home/home-viewer-electron.mjs --packaged` |
| Client cache / 客户端缓存 | `node tests/app/logs-electron.mjs`, `pnpm test tests/updates/installer-cache.test.ts tests/updates/macos-installer.test.ts tests/app/main-startup.test.ts` |
| Update recovery / 升级恢复 | `node tests/updates/update-recovery-electron.mjs` checks rollback, concurrent downloads and installer handoff in a window. Add `--windowed-en` for English with legacy Chinese records. 窗口模式验证回滚、并发下载和安装器交接。加 `--windowed-en` 验证英文界面兼容旧版中文记录。 |
| Module boundaries / 模块边界 | `pnpm test tests/architecture.test.ts` |
| Desktop events and Connector routes / 桌面事件与连接器路由 | `pnpm test tests/app/desktop-events.test.ts tests/connectors`, `node tests/connectors/connectors-network-electron.mjs`, `node tests/connectors/feishu-tools.mjs` |
| Lint and format / 代码和样式规范 | `pnpm run lint`, `pnpm run format:check` |
| Switch alignment / 开关对齐 | `node tests/app/switch-layout.mjs` (Chrome, desktop shell, chat and Web styles / 检查桌面壳、聊天帧与 Web 的开关留白) |
| Web UI (Chrome) / 网页界面 | `pnpm run test:web-styles` (built Web app, local Home session and chat fixtures, six themes, mobile cards and offline reload / Web 构建产物，模拟 Home 登录和对话，验证六套主题、手机卡片和离线刷新) |
| Client and plugin types / 客户端与插件类型 | `pnpm run typecheck` |
| Public plugin guide / 插件文档示例 | `pnpm run build:chat`, `node tests/plugins/plugins-electron.mjs --quickstart`, `node tests/plugins/plugins-electron.mjs --packaged --quickstart` |
| Web and SDK archives / Web 和 SDK 发行包 | `pnpm run test:distribution` |
| Chat and Work / 对话与事项 | `pnpm run build:chat`, `node tests/chat/chat-sessions-electron.mjs`, `node tests/chat/desktop-history-migration.mjs`, `node tests/chat/desktop-stream-electron.mjs` (packaged / 打包后), `node tests/work/work-electron.mjs --book-exchange` |
| Task orchestration / 任务编排 | `pnpm run build:chat`, `pnpm test tests/work/work-plan-editor.test.ts`, `node tests/work/work-electron.mjs --work-plan-editor`, `node tests/work/work-electron.mjs --attention-delivery`, `node tests/work/work-session-recheck.mjs` |
| Portal directory changes and migration / Portal 工作目录与迁移 | `node tests/app/settings-navigation.mjs`, `pnpm test tests/app/settings.test.ts tests/subagent/subagent-apply.test.ts` |
| Work directories and delivery files / 事项工作区和交付文件 | `pnpm run build:chat`, `node tests/work/work-electron.mjs --work-default-directory`, `node tests/work/work-electron.mjs --work-artifact-source`, `node tests/work/work-electron.mjs --work-delivery-declarations`, `node tests/work/work-electron.mjs --work-delivery-preview`, `node tests/work/work-electron.mjs --work-results`, `node tests/work/work-electron.mjs --work-file-links`, `node tests/preview/local-file-preview-electron.mjs` |
| Work layouts / 事项布局 | `pnpm run build:chat`, `node tests/work/work-electron.mjs --work-layout`, `node tests/work/work-electron.mjs --work-task-views`, `node tests/work/work-electron.mjs --work-item-lifecycle` |
| Tool approvals / 工具审批 | `node tests/work/work-electron.mjs --work-codex-approvals`, `pnpm run build:portal`, `node tests/portal/approval-wait-native.mjs`, `node tests/chat/approval-dialog-electron.mjs` (fresh desktop package / 最新桌面测试包). A locked Mac must return `screen_locked` after approval. Live window tests require an unlocked screen and Accessibility and Screen Recording permissions. Mac 锁屏时获批的窗口查询必须返回 `screen_locked`。实测窗口读取需要解锁屏幕并具备辅助功能和屏幕录制权限。 |
| Portal tools / Portal 工具 | `pnpm run build:portal`, `node tests/portal/pi-tool-bridge.mjs` |
| CN and PRE isolation / CN 与 PRE 隔离 | `pnpm run build:portal`, `node tests/portal/environment-isolation-native.mjs` (two local engines, simulated Relay and approvals, real Kit and workspace calls / 本机双引擎，模拟 Relay 与审批，实际调用 Kit 和工作目录工具) |
| Agent runtime / 任务环境 | `pnpm run build:portal`, `pnpm test tests/kits/kit-install.test.ts`, `node tests/portal/portal-permissions-native.mjs`, `pnpm run test:subagent-runtime`. After packaging / 桌面打包后运行 `node tests/updates/packaged-runtime.mjs` |
| Windows worker cleanup and recovery / Windows 执行器回收与恢复 | `pnpm run build:portal`, `pnpm run test:subagent-runtime --windows-restart` (included in Windows `test:all` / Windows 全量检查已覆盖) |
| Work queue on macOS / macOS 执行队列 | `pnpm run build:portal`, `pnpm run test:subagent-runtime --work-default-directory` |
| Context compaction on macOS / macOS 上下文压缩 | `pnpm run build:portal`, `pnpm run test:subagent-runtime --compaction-only` |
| Desktop package / 桌面打包 | `pnpm run package` (macOS local test / macOS 本机测试用 `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run package`) |

Run a single Vitest file with `pnpm test <path>`. For standalone Node tests, follow the build steps and arguments in the [desktop test runner](scripts/test-all.mjs), then run `node <path.mjs>`.

单个 Vitest 用例文件用 `pnpm test <路径>`。单独运行 Node 测试时，按[桌面测试流程](scripts/test-all.mjs)准备构建产物，再用 `node <路径.mjs>` 传入对应参数。

On a logged-in Mac, the packaged smoke test verifies that the background Portal can still read a workspace file after the client quits. Writes require live approval and must leave no file when approval is unavailable. After building Portal, run `PORTAL_DESKTOP_NATIVE_PERMISSION_TESTS=1 pnpm test tests/portal/permissions-macos-background.test.ts` to check both launch modes without a running approval channel.

在已登录的 Mac 上，打包客户端测试会验证退出客户端后，后台 Portal 仍可读取工作区文件。写入需要在线审批，审批不可用时不得创建文件。构建 Portal 后，运行 `PORTAL_DESKTOP_NATIVE_PERMISSION_TESTS=1 pnpm test tests/portal/permissions-macos-background.test.ts` 可验证两种启动权限模式下没有审批通道时的行为。

### Plugin tests / 插件测试

The quickstart tests import the [SDK guide](DEVELOPER-API-SDK.md) example directly. For the optional multi-window suite, download the [Starmap test fixture](https://github.com/chunqing-liu/starmap/tree/43b1ab438921cc1445d98975807b638f023118d2) separately. Run the commands below from the client checkout with your local Starmap source path. The `--packaged` option uses production renderer assets.

带 `--quickstart` 的测试直接使用 [SDK 文档](DEVELOPER-API-SDK.md)中的示例。可选的多窗口测试需要单独下载上述 Starmap 示例。在客户端仓库根目录执行以下命令，把示例路径换成本机的 Starmap 源码目录。`--packaged` 使用生产渲染资源。

```sh
STARMAP=/absolute/path/to/starmap
npm --prefix "$STARMAP" ci
npm --prefix "$STARMAP" run build
pnpm run build:chat
STARMAP_PLUGIN_DIR="$STARMAP/dist" node tests/plugins/plugins-electron.mjs --packaged
```

After packaging the desktop client, run `node tests/work/work-plugin-install-electron.mjs` to check plugin installation and compatibility with existing installations.

桌面端打包后，运行 `node tests/work/work-plugin-install-electron.mjs`，检查插件安装流程及对已有安装的兼容性。

### Continuous integration / 持续集成

GitHub hosts the client source and version tags. Pull requests, branch pushes and tags do not start GitHub builds or tests. [Desktop tests](.github/workflows/desktop-tests.yml) and [Windows Portal recovery](.github/workflows/windows-portal-recovery.yml) are manual workflows. They follow both repositories’ `main` branches. The [legacy release workflow](.github/workflows/release.yml) requires a verified historical tag run.

GitHub 托管客户端源码和版本标签。PR、分支推送和标签均不会触发 GitHub 自动构建或测试。[桌面测试](.github/workflows/desktop-tests.yml)和 [Windows Portal 恢复测试](.github/workflows/windows-portal-recovery.yml) 仅供手动运行，跟随两个仓库的 `main` 分支。[历史发布工作流](.github/workflows/release.yml)仅接受已通过预检的旧标签运行编号。

### Desktop releases / 桌面发布

Push any Heart Portal changes first. Update the submodule pointer, the base version in `package.json` and the release notes below. After merging into `main`, tag the reviewed commit and push only the new tag. GitLab polls the tags hourly, verifies the commit belongs to `main` and builds the pinned client and submodule for macOS arm64, macOS x64 and Windows x64. GitLab runs tests, verifies the packages and registers a draft in the matching service. Review the draft before release.

先推送 Heart Portal 的改动，再更新子模块引用、`package.json` 基础版本和对应的版本说明。合入 `main` 后，给已审核的提交打标签，只推送该标签。独立的 GitLab 桌面发布项目每小时扫描 GitHub 标签，确认提交已进入 `main`，锁定源码和子模块，构建 macOS arm64、macOS x64 与 Windows x64。通过测试和验包后，流水线按渠道签名、上传并在对应服务登记草稿，审核后上线。

| GitHub tag / 源码标签 | App / 客户端版本 | Service / 服务 | Update API tag / 更新接口标签 | Notes / 说明 |
| --- | --- | --- | --- | --- |
| `cn-v0.1.22` | `0.1.22` | CN · stable | `v0.1.22` | [CN](desktop/RELEASE_NOTES_CN.md) |
| `v0.1.22-rc.8` | `0.1.22-rc.8` | PRE · rc | `v0.1.22-rc.8` | [RC](desktop/RELEASE_NOTES.md) |
| `v0.1.22-beta.1` | `0.1.22-beta.1` | PRE · beta | `v0.1.22-beta.1` | [Beta](desktop/RELEASE_NOTES.md) |

For `cn-v0.1.22`, GitLab runs the full package tests, signing and notarization on explicit dispatch only. The signed packages stay on the build machines. Scheduled delivery, OSS uploads and update registration are disabled for this tag.

`cn-v0.1.22` 仅在明确触发时执行完整测试、签名和公证。成品留在构建机上。此标签跳过定时交付，不上传 OSS，也不在更新服务登记。

Keep the original GitHub tag `v0.1.22` for the [RC 4 migration](docs/desktop-update-migration.md). The `cn-` prefix belongs only to stable source tags. To check an existing tag without uploading, run the protected GitLab pipeline with `MODE=check` and `RELEASE_TAG`. A scheduled delivery runs separately. Avoid starting another package job for a tag already dispatched.

保留 GitHub 原有的 `v0.1.22` 供 [RC 4 迁移](docs/desktop-update-migration.md)使用。`cn-` 只用于正式版源码标签。手动验包时在受保护的 GitLab 流水线填写 `MODE=check` 和 `RELEASE_TAG`，该次验包不上传。定时交付仍会单独执行，已派发的标签不要再手动启动制包。

The desktop suite runs on macOS and Windows. The packaged Town tests use a preview build. A stable release tag selects an RC only for the test package. Use a preview package with `--reuse-package`. Use `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run test:all` on macOS and `pnpm run test:all` on Windows. Hosted macOS runners skip the login service tests. Check `test-results/summary.md` for failures and skipped steps.

桌面测试覆盖 macOS 和 Windows。小镇成品测试使用预览版。即使当前是正式版标签，也只为这项测试构建 RC 包。使用 `--reuse-package` 时请提供预览包。在 macOS 上运行 `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run test:all`，在 Windows 上运行 `pnpm run test:all`。托管的 macOS 运行器会跳过登录服务测试。失败和跳过的步骤见 `test-results/summary.md`。

When editing GitHub Actions, run the workflow linter from the [shared checks](.github/workflows/checks.yml). Review changes to permissions and runner requirements when updating actions or reviewing [Dependabot](.github/dependabot.yml) pull requests.

修改 GitHub Actions 工作流后，按[公共检查流程](.github/workflows/checks.yml)运行 actionlint。更新 Action 或审查 [Dependabot](.github/dependabot.yml) 的 PR 时，核对权限和运行环境要求的变化。

### Dependency changes / 依赖变更

The client and bundled Pi use separate lockfiles. Check both, then run the packaging tests for the affected runtime. Electron appears under `devDependencies` and ships in the application. Include it when reviewing advisories.

客户端和内置 Pi 分别锁定依赖。根目录的生产依赖审计不包含 Electron 和 Pi。请分别核对下列报告，升级后用实际打包产物回归。涉及安全漏洞时按[安全报告流程](SECURITY.md)私下反馈。

```sh
pnpm audit
pnpm audit --prod
pnpm --dir scripts/portal-runtime/pi audit --prod
```
