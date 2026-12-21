# Contributing / 参与贡献

[English](#english) · [简体中文](#简体中文)

## English

A reproducible issue, a documentation fix or a small plugin example is a good first contribution. You can write in English or Chinese.

### Reproduce a problem

Include the client version, OS and architecture, steps, expected result and what happened. For Web, include the browser and deployment mode. Replace Loom links, tokens, private messages and local paths with examples before sharing screenshots or logs. Report [security vulnerabilities](SECURITY.md) privately.

### Make a change

Use Node.js 22 (at least 22.13) or 24+. Start with the [quick checks](#checks), [desktop setup](README.md#run-from-source) or [plugin SDK](plugins/sdk/README.md).

- Use the [architecture guide](docs/architecture.md#english) to find the feature that owns the behavior. Run `pnpm run check` before testing the affected flow.
- Describe the problem and the user-visible change in the pull request. Include a regression test or steps to verify the result. Note any skipped checks and which external services you replaced.
- Preserve upstream notices when importing code or assets. See the [checks](#checks) and [brand guidelines](BRAND_GUIDELINES.md#english). Contributions submitted for inclusion follow [Apache-2.0, section 5](LICENSE) unless explicitly stated otherwise or covered by a separate agreement.

Run `pnpm run format` to apply the [shared format](.prettierrc.json) to desktop and Web sources. Use type-only imports for types. The [lint rules](eslint.config.mjs) disallow explicit `any` in Chat, shared protocols and preload. Handle promises in the chat runtime and history modules, shared protocols and preload. Use `void` only for intentional background work that handles its own failures.

### Localizing the client

Add all bundled languages (currently English and Simplified Chinese) to one entry in the [dictionary for the owning layer](docs/architecture.md#localization). Declare new namespaces in that dictionary’s `LocaleNamespaceMap` augmentation. Import its typed `t` function and translate the whole message, including accessible names. Use named values such as `t('downloadFileName', { name })` so each language can order them naturally. Pass translated labels to shared controls. Keep identifiers, protocol values, user content and stored history independent of translations.

Run `pnpm test tests/i18n.test.ts` to check for missing bundled translations, unused keys, mismatched placeholders, inline Chinese copy and hardcoded JSX labels. For a protocol literal or legacy alias that must remain unchanged, explain the reason in a preceding `// i18n-ignore:` comment. Use `// i18n-data:` on the declaration of input aliases or other language data. Apply it to a whole file only when the file contains exclusively such data.

## 简体中文

可以从补充复现步骤、修正文档或提供插件示例开始。中文和英文都可以。

### 反馈问题

请提供客户端版本、系统与处理器架构、复现步骤、预期和实际结果。网页版请附浏览器和部署方式。分享日志或截图前，用示例替换 Loom 链接、令牌、私人消息和本机路径。[安全漏洞](SECURITY.md)请私下报告。

### 提交改动

请使用 Node.js 22（至少 22.13）或 24 及以上版本。可从[快速检查](#checks)开始，桌面开发参考[源码运行说明](README_CN.md#从源码运行)，插件开发参考 [SDK](plugins/sdk/README.md)。

- 从[架构指南](docs/architecture.md#简体中文)找到所属功能，遵循[开发约定](AGENTS.md)。先运行 `pnpm run check`，再验证受影响的流程。
- 在 PR 里说明问题和用户能观察到的变化，提供回归测试或验证步骤，注明跳过的检查和使用替身的外部服务。
- 引入外部代码或素材时保留来源和许可声明。请参阅[检查清单](#checks)和[品牌使用指南](BRAND_GUIDELINES.md#简体中文)。除非另有明确声明或单独协议，提交给项目合入的贡献适用 [Apache-2.0 第 5 条](LICENSE)。

运行 `pnpm run format` 按[统一配置](.prettierrc.json)格式化桌面和 Web 源码，类型使用 `import type` 或行内 `type`。[静态检查](eslint.config.mjs)禁止在聊天模块、共享协议和 preload 使用显式 `any`。聊天运行时与历史模块、共享协议和 preload 还会检查未处理的 Promise。只有自行处理失败的后台任务才用 `void` 标识。

### 客户端国际化

在[所属模块的词典](docs/architecture.md#localization)里为同一个键填写所有随包语言（当前为 `en` 和 `zh`）。新命名空间在词典内扩展 `LocaleNamespaceMap` 声明，使用方从该文件导入有类型约束的 `t`。界面文案和无障碍名称都按完整句子翻译，用 `t('downloadFileName', { name })` 这样的具名参数让译文自行安排语序。把翻译好的标签传给通用控件。业务标识、协议字段、用户内容和已保存的历史记录保持原样。

`pnpm test tests/i18n.test.ts` 检查随包词典覆盖范围、未引用的词典键、占位符不一致、内联中文和写死的 JSX 标签。必须保留的协议字面量或历史别名在上一行用 `// i18n-ignore:` 说明原因。输入别名等语言数据在对应变量声明前标注 `// i18n-data:`。仅当整个文件都属于这类数据时才使用文件级标注。

## Checks

When migrating an existing checkout from npm, move the old root `node_modules` out of the project before running `pnpm install --frozen-lockfile`. Stale nested packages can make Electron Forge exit before it displays its first progress line in an interactive terminal.

从 npm 切换到 pnpm 时，先把仓库根目录的旧 `node_modules` 移出项目，再运行 `pnpm install --frozen-lockfile`。残留的嵌套依赖可能让 Electron Forge 在交互式终端显示第一行进度前就退出。

The [shared CI job](.github/workflows/checks.yml) runs these checks without Rust, signing credentials or a native Electron download. To switch to desktop development, run `pnpm install --frozen-lockfile` again without the skip flag.

以下命令在仓库根目录执行，适用于没有 Rust、签名证书和 Electron 二进制文件的环境。切换到桌面开发时，去掉跳过下载的变量，重新执行 `pnpm install --frozen-lockfile`。

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
pnpm run check
pnpm test tests/web tests/repository.test.ts
pnpm run test:distribution
```

| Change / 改动 | Local checks / 本地检查 |
| --- | --- |
| Desktop code / 桌面代码 | `pnpm run check`, `pnpm test` |
| Home cloud data / Home 云端数据 | `pnpm test tests/home/privacy.test.ts`, `node tests/home/privacy-electron.mjs` (isolated Home fixture / 使用隔离的模拟服务) |
| Languages / 语言切换 | `pnpm test tests/i18n.test.ts`, `pnpm run test:web-styles`, `node tests/plugins/dsh-lifecycle.mjs`, `node tests/work/work-electron.mjs --work-i18n`. After packaging / 桌面打包后运行 `node tests/app/language-electron.mjs`, `node tests/chat/desktop-stream-electron.mjs`, `node tests/home/home-viewer-electron.mjs --packaged` |
| Client cache / 客户端缓存 | `node tests/app/logs-electron.mjs`, `pnpm test tests/updates/installer-cache.test.ts tests/updates/macos-installer.test.ts tests/app/main-startup.test.ts` |
| Update recovery / 升级恢复 | `node tests/updates/update-recovery-electron.mjs --windowed-en` checks English with legacy records. Run `node tests/updates/update-recovery-electron.mjs` on an unlocked Mac for native fullscreen. 英文窗口模式验证历史记录兼容性，原生全屏测试需要解锁 Mac。 |
| Module boundaries / 模块边界 | `pnpm test tests/architecture.test.ts` |
| Desktop events and Connector routes / 桌面事件与连接器路由 | `pnpm test tests/app/desktop-events.test.ts tests/connectors`, `node tests/connectors/connectors-network-electron.mjs` |
| Lint and format / 代码和样式规范 | `pnpm run lint`, `pnpm run format:check` |
| Web UI (Chrome) / 网页界面 | `pnpm run test:web-styles` |
| Client and plugin types / 客户端与插件类型 | `pnpm run typecheck` |
| Public plugin guide / 插件文档示例 | `pnpm run build:chat`, `node tests/plugins/plugins-electron.mjs --quickstart`, `node tests/plugins/plugins-electron.mjs --packaged --quickstart` |
| Web and SDK archives / Web 和 SDK 发行包 | `pnpm run test:distribution` |
| Chat and Work / 对话与事项 | `pnpm run build:chat`, `node tests/chat/chat-sessions-electron.mjs`, `node tests/chat/desktop-history-migration.mjs`, `node tests/chat/desktop-stream-electron.mjs` (packaged / 打包后), `node tests/work/work-electron.mjs --book-exchange` |
| Task orchestration / 任务编排 | `pnpm run build:chat`, `pnpm test tests/work/work-plan-editor.test.ts`, `node tests/work/work-electron.mjs --work-plan-editor`, `node tests/work/work-electron.mjs --attention-delivery` |
| Portal directory changes and migration / Portal 工作目录与迁移 | `node tests/app/settings-navigation.mjs`, `pnpm test tests/app/settings.test.ts tests/subagent/subagent-apply.test.ts` |
| Work directories and delivery files / 事项工作区和交付文件 | `pnpm run build:chat`, `node tests/work/work-electron.mjs --work-default-directory`, `node tests/work/work-electron.mjs --work-results`, `node tests/work/work-electron.mjs --work-file-links`, `node tests/preview/local-file-preview-electron.mjs` |
| Work layouts / 事项布局 | `pnpm run build:chat`, `node tests/work/work-electron.mjs --work-layout`, `node tests/work/work-electron.mjs --work-task-views`, `node tests/work/work-electron.mjs --work-item-lifecycle` |
| Tool approvals / 工具审批 | `node tests/work/work-electron.mjs --work-codex-approvals`, `pnpm run build:portal`, `node tests/portal/approval-wait-native.mjs`, `node tests/chat/approval-dialog-electron.mjs` (fresh desktop package / 最新桌面测试包) |
| Portal tools / Portal 工具 | `pnpm run build:portal`, `node tests/portal/pi-tool-bridge.mjs` |
| Agent runtime / 任务环境 | `pnpm run build:portal`, `pnpm test tests/kits/kit-install.test.ts`, `node tests/portal/portal-permissions-native.mjs`, `pnpm run test:subagent-runtime`. After packaging / 桌面打包后运行 `node tests/updates/packaged-runtime.mjs` |
| Work queue on macOS / macOS 执行队列 | `pnpm run build:portal`, `pnpm run test:subagent-runtime --work-default-directory` |
| Context compaction on macOS / macOS 上下文压缩 | `pnpm run build:portal`, `pnpm run test:subagent-runtime --compaction-only` |
| Desktop package / 桌面打包 | `pnpm run package` (macOS local test / macOS 本机测试用 `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run package`) |

Run a single Vitest file with `pnpm test <path>`. For standalone Node tests, follow the build steps and arguments in the [desktop test runner](scripts/test-all.mjs), then run `node <path.mjs>`.

单个 Vitest 用例文件用 `pnpm test <路径>`。单独运行 Node 测试时，按[桌面测试流程](scripts/test-all.mjs)准备构建产物，再用 `node <路径.mjs>` 传入对应参数。

The quickstart tests import the [SDK guide](DEVELOPER-API-SDK.md) example directly. For the optional multi-window suite, download [Starmap v1.3.0](https://github.com/chunqing-liu/starmap/tree/43b1ab438921cc1445d98975807b638f023118d2) separately. From the client checkout, replace the sample path with your local Starmap source directory.

```sh
STARMAP=/absolute/path/to/starmap
npm --prefix "$STARMAP" ci
npm --prefix "$STARMAP" run build
pnpm run build:chat
STARMAP_PLUGIN_DIR="$STARMAP/dist" node tests/plugins/plugins-electron.mjs --packaged
```

带 `--quickstart` 的测试直接使用 SDK 文档示例。多窗口测试另需构建上述 Starmap 示例，设置 `STARMAP_PLUGIN_DIR` 为其 `dist` 绝对路径并去掉 `--quickstart`。这里的 `--packaged` 使用生产渲染资源。先打包，再运行 `node tests/work/work-plugin-install-electron.mjs`，验证安装包不含事项示例、旧官方安装请求返回 404，且已有安装仍可管理。

### CI and releases / 持续集成与发布

Pushes to `main` and manual desktop tests use both repositories’ `main` branches. The client sets the Heart Portal branch in [.gitmodules](.gitmodules). To reproduce that pairing in a clean client checkout on `main`, run `git submodule update --init --remote -- heart-portal`. Pull requests test the merge result and its recorded submodule revision.

主仓推送到 `main` 和手动桌面测试都使用两个仓库的 `main`。在干净的主仓 `main` 上用 `git submodule update --init --remote -- heart-portal` 可复现这组版本。PR 检查使用合并结果和其中记录的子模块版本。

[Desktop CI](.github/workflows/desktop-tests.yml) runs `pnpm run test:all` on macOS and Windows. Hosted runners set `PORTAL_DESKTOP_TEST_BACKGROUND=0` to skip the macOS login service. For local macOS runs, use `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run test:all`. Check `test-results/summary.md` for skipped coverage and failed steps.

主分支和 PR 的桌面测试使用本地测试签名。macOS 本机运行全套测试用 `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run test:all`，报告在 `test-results/summary.md`。托管运行器用 `PORTAL_DESKTOP_TEST_BACKGROUND=0` 跳过真实登录服务。

The [tag workflow](.github/workflows/release.yml) builds the tagged commit and its pinned Heart Portal revision. Push the submodule changes before updating the client reference. Use `vX.Y.Z`, `vX.Y.Z-beta.N` or `vX.Y.Z-rc.N` with a numeric base matching `package.json`. Use the original push run ID to retry a build.

[标签构建](.github/workflows/release.yml)使用标签提交和锁定的 Heart Portal 版本。先推送子模块改动，再更新客户端引用。标签用 `vX.Y.Z`、`vX.Y.Z-beta.N` 或 `vX.Y.Z-rc.N`，各段数字不能有前导零，基础版本须与 `package.json` 一致。用首次通过预检的推送运行编号重试构建。请勿在 PR 中提交证书或令牌。

The final GitHub Release `v0.1.22` delivers [0.1.22 RC 4](desktop/github-migration.json) to clients through 0.1.21. Those clients only accept a numeric Latest release with the prerelease flag off. The [workflow](.github/workflows/release.yml) sets `PORTAL_DESKTOP_GITHUB_MIGRATION=1` for this tag alone. The native version stays numeric. The application and runtime manifest carry `0.1.22-rc.4`. Both publication paths use `--github-migration` to verify that exact build and generate numeric filenames and checksums. Keep this release as Latest and reserve RC 4 for it.

GitHub 最后一次发布使用 `v0.1.22`，实际安装 [0.1.22 RC 4](desktop/github-migration.json)。构建、发布校验和客户端迁移共用这一版本。0.1.21 及更早的更新器只识别数字版本，拒绝标为预发布的版本。发布标题和说明须明确写出 RC 4。旧客户端升级前显示 0.1.22，安装后设置菜单显示 RC 4。此标签专用于迁移，保持 Latest，禁止用正式版覆盖或移动标签。后续 RC 从 `v0.1.22-rc.5` 开始。

Keep Developer ID signing and the Windows review. [Complete publication](.github/workflows/publish-existing.yml) requires three successful native builds in one run on the tagged commit. Rebuild from the original push or retry using its run ID. When review is enabled, supply the reviewed Windows digest and use the numeric filenames from the release draft.

保留 Developer ID 签名和 Windows 审核。启用审核时先生成草稿，审核人通过[完成发布](.github/workflows/publish-existing.yml)提交构建运行编号和 Windows 审核摘要。该流程要求在标签提交上同一次运行的三个原生构建全部成功。重建时重跑首次推送，或用原推送运行编号重试。两个发布入口都用 `node scripts/stage-release.mjs artifacts release v0.1.22 target --github-migration` 核验包内外清单的 `releaseVersion` 为 `0.1.22-rc.4`，仅对 GitHub 使用数字文件名并重新生成 SHA256SUMS.txt。

Build stable 0.1.22 independently in GitLab with `CI_COMMIT_TAG=v0.1.22` and the migration flag unset. Keep the two repositories' tags independent. Register stable artifacts only in the desktop service. Never import the numeric GitHub release as stable.

正式版 0.1.22 在 GitLab 独立构建，使用 `CI_COMMIT_TAG=v0.1.22`，不设置迁移变量。两个仓库的同名标签独立管理，请勿互相同步。正式版使用独立的发布说明、签名包和校验清单，只登记到桌面更新服务的 `stable` 渠道。禁止将 GitHub 迁移包按数字标签导入正式渠道。

For beta, RC and later stable tags, GitHub builds, tests and retains three artifacts for 30 days. Download `portal-desktop-macos-arm64`, `portal-desktop-macos-x64` and `portal-desktop-windows-x64` from the same successful run. Each contains the installer, ZIP and runtime manifest. macOS uses ad-hoc signatures for tests. Sign and rebuild the distribution packages in GitLab before uploading to OSS and registering the assets and release notes together.

Beta、RC 和后续正式版只做构建、测试和制品校验。GitLab 从同一次成功运行下载上面的三份 Artifacts，保留各自目录名。每份包含 `out/make/` 下的安装包和 ZIP，以及 `resources/runtime-bundle.json`。macOS 临时签名仅供测试。GitLab 用 `node scripts/release-tag.mjs "$CI_COMMIT_TAG"` 核对标签，原生安装包使用数字基础版本，清单的 `releaseVersion` 记录完整版本。签名改变 Portal 二进制后，重新生成并同步包内外清单，再签应用、重打 ZIP 和安装包并验签。用 `node scripts/stage-release.mjs artifacts release "$CI_COMMIT_TAG" target` 汇总签名后的 10 个制品并计算校验和，再上传 OSS，随构建提交的 `desktop/RELEASE_NOTES.md` 一次登记。GitHub 不再单独推送更新日志。

The [desktop updater](desktop/main/updates/checker.ts) calls `GET https://beings.town/api/v1/desktop/updates` with `platform`, `arch`, the complete installed `current_version` without the leading `v`, and `channel`. RC, Beta and stable each accept only newer versions on their own channel. The service must filter by channel before comparing versions and return no update when that channel has no newer build. The client rejects cross-channel recommendations and never falls back to GitHub.

[客户端更新](desktop/main/updates/checker.ts)按安装版本固定渠道。启动、定时、设置菜单和 macOS 帮助菜单使用同一规则。服务端应先筛选平台、架构和渠道，再比较完整版本号。本渠道没有新版时返回 `update_available: false`，不回退到正式版。客户端拒绝跨渠道请求。若旧服务向 RC 或 Beta 推荐正式版，客户端显示本渠道无更新并清除下载入口。查询失败时保留当前版本，重试时重新请求下载入口。下载跟随 302，校验实际字节数和 SHA-256。设置菜单在版本号旁显示 RC 或 Beta 和序号，正式版仅显示数字版本。诊断日志记录完整版本号。

Native tests intercept HTTPS locally. The historical Windows baseline requests GitHub release metadata, checksums and the numeric installer. The macOS fixture and current clients request desktop update metadata and then the installer. Run `node tests/updates/update-progress.mjs` for the menu and `node tests/updates/update-recovery-electron.mjs --windowed-en` for IPC and retry.

原生升级测试在本地拦截 HTTPS。历史 Windows 客户端通过 GitHub 获取版本、校验清单和数字文件名安装包，重启后核对完整 RC 版本和渠道。macOS 使用修改过基础版本的本地测试包验证更新、替换与重启。运行 `node tests/updates/update-progress.mjs` 检查版本标签和键盘操作，运行 `node tests/updates/update-recovery-electron.mjs --windowed-en` 验证跨渠道拒绝和重试。

[Release targets](scripts/release-targets.json) define the build matrix and artifact names. Change `runner` when updating the CI image. Keep `target` stable for downloads and `legacy` for validating historical builds.

[发布平台表](scripts/release-targets.json)同时用于构建、重发和产物校验。升级运行环境只改 `runner`。保留 `target` 供下载，保留 `legacy` 用于校验历史构建。

Use the major version tags for GitHub Actions and the stable Rust toolchain. [Dependabot](.github/dependabot.yml) groups weekly Action updates for review. Verify the upstream release and review changes to permissions and runner requirements before merging.

GitHub Actions 跟随主版本标签，Rust 工具链使用 stable。运行编号由重试时提供，工作流编号从当前仓库查询，fork 无需修改。Dependabot 每周汇总更新建议，合并前请核对上游版本、权限和运行环境。可用 `go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12` 检查工作流，安装 ShellCheck 后还会检查内嵌脚本。

### Dependency changes / 依赖变更

The client and bundled Pi use separate lockfiles. Check both, then run the packaging tests for the affected runtime. Electron appears under `devDependencies` and ships in the application. Include it when reviewing advisories.

客户端和内置 Pi 分别锁定依赖。根目录的生产依赖审计不包含 Electron 和 Pi。请分别核对下列报告，升级后用实际打包产物回归。涉及安全漏洞时按[安全报告流程](SECURITY.md)私下反馈。

```sh
pnpm audit
pnpm audit --prod
pnpm --dir scripts/portal-runtime/pi audit --prod
```
