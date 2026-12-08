# GitLab 发布与双端版本 Tag

源码可在 GitHub 或内部 GitLab 创建版本 Tag；所有测试、Tag 协调、构建和 OSS 发布均由根目录 `.gitlab-ci.yml` 在 GitLab 执行。GitHub 不运行 Actions，不创建二进制 Release。

内部项目：[Beings/beings-desktop](http://git.d5techs.com.cn/Beings/beings-desktop)。GitHub 源码仓库为 `d5z/portal-desktop`。

当前提交提供流水线和接口约定；不代表已安装 Runner、配置服务器权限、启动定时任务或接通 OSS。`CI_TESTS_ENABLED`、`RELEASE_BUILD_ENABLED`、`RELEASE_UPLOAD_ENABLED` 默认均为 `false`，先接通 Tag 协调，再按需要启用。

## Tag 规则与同步方向

1. 仅接受 `vX.Y.Z` 正式版本，不接受前导零或预发布后缀。Tag 必须与该提交中的 `package.json.version`、`package-lock.json.version` 和根 package 的 lockfile 版本一致。
2. Tag 提交必须位于 **两边 main 的 first-parent 历史**。允许 main 当前提交或历史发布点；未合并分支及只通过 merge 第二父链进入 main 的 feature 提交不接受。版本修改应先合入 main，再在 main 上打 Tag。
3. 两边同名 Tag 必须指向相同 Git 对象。Annotated Tag 的消息、签名等也随同一对象复制；不要两边各自重新创建 annotated Tag。
4. 已存在的不同对象视为冲突，停止整个同步批次，不覆盖、不移动、不删除 Tag。修改已发布版本应使用新版本号。
5. 流水线只同步 Tag，不替你合并或同步 main。先让源码提交进入两边 main，再创建 Tag。

Git 的 Tag 本身不属于某个分支。这里的“只能在 main 打 Tag”是发布入口的提交校验：错误 Tag 即使在网页创建成功，也不能同步到另一端或进入构建。它不能替代 GitHub/GitLab 的服务端创建权限，也不宣称可以阻止管理员在网页上创建任意 Tag。

| Tag 创建位置 | 到 GitLab 的方式 | 后续行为 |
| --- | --- | --- |
| GitLab | Tag push 直接创建流水线 | 校验 → 复制同一对象到 GitHub → 构建入口 |
| GitHub | GitLab main 定时任务检查；也可手动运行 main 流水线 | 校验 → 推送 Tag 到 GitLab → GitLab Tag 流水线 |

不在 GitHub 配 webhook token 或 Actions。建议在 GitLab **Build → Pipeline schedules** 为受保护的 `main` 创建每 5 分钟一次的计划（`*/5 * * * *`，实际频率受实例设置限制）。普通 main push 也执行同步。调度意味着 GitHub Tag 不是立即触发；要立即处理，可在 GitLab 手动运行 main 流水线。

`release-tags` resource group 串行协调两边 Tag。同步后再次确认两个远端的对象值，并在 Tag 流水线输出 `release-source.json`，记录版本、源码 SHA、Tag 对象和 GitLab pipeline ID。网络中断导致只完成一边时，重试会保留相同 Tag，只补齐缺失的一边。

若 GitLab Tag 流水线因另一端 main 尚未同步而失败，先同步 main，再重试该 Tag 流水线。定时同步只负责补齐 Tag，不会自动重跑已有的失败构建。

## 首次接入

1. 将包含 `.gitlab-ci.yml` 的同一 main 提交推送到 GitHub 和 GitLab。新建的空 GitLab 仓库必须先有 main。使用项目页面给出的 **SSH Clone 地址**，不要通过当前 HTTP 页面地址传输访问令牌。本文不假设服务器 SSH 端口。
2. 两边保护 main；GitLab 保护 `v*` Tag，仅允许发布维护者及同步身份创建。GitHub 为 `v*` 配置对应 Tag ruleset，限制创建身份并禁止随意更新和删除。两端同步身份也需要相应授权。
3. 注册控制 Runner，配置可信 SSH 主机密钥及有两端 Tag 写权限的独立 SSH 身份。权限只给所需仓库，不给 OSS 或 Apple 凭据。
4. `.gitlab-ci.yml` 已配置两端 SSH Clone 地址：GitLab 为 `ssh://git@newgit.d5techs.com.cn:8084/Beings/beings-desktop.git`，GitHub 为 `git@github.com:d5z/portal-desktop.git`。需要迁移时，在 GitLab **Settings → CI/CD → Variables** 覆盖 `RELEASE_GITLAB_URL` / `RELEASE_GITHUB_URL`。URL 中不嵌入 token；认证由控制 Runner 的 SSH 配置提供。
5. 配置 main 的同步计划，并先手动运行一次 main 流水线检查。首次同步会检查并补齐所有缺失的 `v*` Tag；保留构建开关关闭，先处理历史版本冲突。两边已经相同的 Tag 不会重新推送或重复触发。
6. Runner 和私有适配器就绪后才开启测试、构建、上传开关。首次真实发布使用包含新 CI 配置的新版本提交。

推送 Tag 的 GitLab 身份应能触发正常 push 流水线。不要改成使用 `CI_JOB_TOKEN` 回推：这种推送不会自动触发新流水线。两边 Tag 保护、计划任务和 SSH 权限属于服务端配置，提交 YAML 不会自动替你设置。

GitLab 中可从 **Code → Tags → New tag** 创建版本，`Create from` 选择已进入两边 main 的提交 SHA。无需创建 GitLab Release 或 GitHub Release。

## Runner 与构建入口

Runner 标签均可通过同名 GitLab 变量覆盖。控制和 OSS Runner 使用 Linux shell，安装 Node.js 22.12+、Git、Python 3；Mac/Windows 使用对应系统与架构的 Node、Rust 和原生工具链。桌面 E2E 需要已登录图形会话。

| 配置变量 | 默认 Runner 标签 | 用途 |
| --- | --- | --- |
| `CI_CONTROL_RUNNER` | `beings-ci-control` | Tag 协调、汇总三组产物和摘要 |
| `CI_MACOS_ARM64_TEST_RUNNER` | `beings-test-macos-arm64` | Apple Silicon 无发布凭据测试 |
| `CI_MACOS_X64_TEST_RUNNER` | `beings-test-macos-x64` | Intel Mac 无发布凭据测试 |
| `CI_WINDOWS_X64_TEST_RUNNER` | `beings-test-windows-x64` | Windows 无发布凭据测试 |
| `CI_MACOS_ARM64_BUILD_RUNNER` | `beings-release-macos-arm64` | Apple Silicon 正式签名包 |
| `CI_MACOS_X64_BUILD_RUNNER` | `beings-release-macos-x64` | Intel Mac 正式签名包 |
| `CI_WINDOWS_X64_BUILD_RUNNER` | `beings-release-windows-x64` | Windows x64 NSIS/ZIP |
| `CI_OSS_RUNNER` | `beings-release-oss` | 私有上传接口、最终版本登记 |

测试与发布 Runner 分离；控制、签名、OSS Runner 设置为 Protected，并只接收本项目受信发布任务。外部贡献的 MR 只能在不持有这些凭据的测试 Runner 执行。变量涉及秘密时设置 Protected、Masked/Hidden，并限定 Environment scope：

| Job 环境 | 可用的私有配置 |
| --- | --- |
| `release/sync` | Git 同步配置；SSH 身份留在控制 Runner |
| `release/build/darwin-arm64`、`release/build/darwin-x64` | Apple 公证凭据、`MACOS_FINALIZE_SCRIPT`、`PORTAL_DESKTOP_MAC_KEYCHAIN` |
| `release/build/win32-x64` | `PORTAL_DESKTOP_BASELINE_SETUP`，已校验的上一版安装包路径 |
| `release/oss` | `RELEASE_UPLOAD_SCRIPT` 及适配器所需的 OSS 私有凭据 |

开关、Runner 标签和仓库 URL 用普通变量，不使用 environment scope 控制 `rules`。私有脚本使用 GitLab **File** 类型变量；平台支持时开启隐藏，至少限制为 Protected 且使用上述环境范围。含换行的 File 内容不一定满足 Masked 校验，脚本不要硬编码密钥，应读取单独的受保护变量。

`release:build` 先核对 Runner 平台/架构和已校验源码，再执行 `npm ci`、类型检查、`npm run make`、完整 `test:all -- --reuse-package`，以及平台安装升级验证。Mac 机器预先配置专用签名 Keychain，使用已有 Forge 签名逻辑；不会把证书私钥导出到产物。正式 Tag 禁止 ad-hoc 签名。

三组 artifacts 继续使用旧命名 `portal-desktop-macos-14`、`portal-desktop-macos-15-intel`、`portal-desktop-windows-latest`，仅为兼容已有 staging 脚本，不要求使用 GitHub Runner 或这些 macOS 系统版本。三组构建全部成功后，`scripts/stage-release.mjs` 验证配套清单、ZIP 内引擎摘要，生成最终 `release/` 和 `SHA256SUMS.txt`。

## macOS 公证适配器

`MACOS_FINALIZE_SCRIPT` 是私有 Node.js ESM 脚本，作为 GitLab File 变量注入，仅在 Mac 构建环境可用。入口参数：

```text
process.argv.slice(2) = [outDirectory, tag]
```

在正式 `make` 和常规测试完成后调用。适配器应：

1. 公证并 staple `out/Portal Desktop-darwin-<arch>/Portal Desktop.app`。
2. 使用最终应用重建对应 ZIP 和 DMG；DMG 按现有身份签名，并完成公证/staple。保留 `make` 的路径和文件名。
3. 成功才返回 0，Apple 拒绝或操作失败返回非零。不要输出认证信息。

流水线随后检查 app/DMG 的 stapled ticket、app 的 Gatekeeper 评估，以及既有 DMG/ZIP 签名、安装与升级测试。缺少适配器直接失败，不将未公证包当作可公开发布的包。真实适配器和 Apple 认证参数尚需在内部配置。

## OSS 私有上传接口

`RELEASE_UPLOAD_SCRIPT` 是私有 Node.js ESM 脚本，由 GitLab File 变量提供，运行在独立 OSS Runner。仓库只定义调用协议，不包含真实 URL、Bucket 或密钥；不新增公共 HTTP 上传服务。

```text
process.argv.slice(2) = [phase, releaseDirectory, sourceFile]
phase = upload | promote
releaseDirectory = release
sourceFile = release-source.json
```

- `upload`：读取最终摘要，上传该版本的全部产物及源码记录，核对远端上传结果；成功后返回 0。版本目录应固定、重试幂等，同名不同内容应拒绝。此阶段不改变用户可见的最新版本。
- `promote`：确认所有产物就绪后，再调用内部版本登记接口或更新 OSS 的版本清单。检查当前版本，避免较旧流水线覆盖较新版本。失败返回非零。

这两个阶段顺序执行，并用 `oss-release` resource group 串行发布；`upload` 失败不会执行 `promote`。适配器通过环境变量读取内部接口、认证方式或 OSS 凭据，不打印请求 URL 中的认证参数，不上传凭据或私有脚本。具体 HTTP/OSS SDK 实现、下载域名、版本清单格式和服务端幂等由内部适配器接入，不预设一个不存在的接口。

当前只预留上传和登记流程，**客户端更新器仍使用 GitHub Release API**。接通 OSS 上传不会自动让客户端切换下载源；公开下载域名和更新清单协议确定后，需要单独修改 `desktop/main/updates/checker.ts` 和 `manual-installer.ts`。不要仅开启上传就宣称客户端已支持 OSS 自动更新。

## 本地验证

```bash
npx vitest run tests/release-tags.test.ts tests/release-assets.test.ts
```

测试在临时 bare Git 仓库验证两端同步、annotated Tag 对象一致性、重复执行、非 main 提交、冲突、版本及 lockfile 错配；不会向真实服务器推送。私有适配器测试验证参数和失败退出码，不上传 OSS。GitLab 实例 CI Lint、真实 Runner 构建、Apple 公证及 OSS 上传需在相应内部环境单独验证。

参考：[GitLab Tag](https://docs.gitlab.com/user/project/repository/tags/)、[Protected tags](https://docs.gitlab.com/user/project/protected_tags/)、[CI/CD variables](https://docs.gitlab.com/ci/variables/)、[Job token push 行为](https://docs.gitlab.com/ci/jobs/ci_job_token/)。
