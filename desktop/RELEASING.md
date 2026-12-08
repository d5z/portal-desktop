# GitHub 版本与 GitLab 发布

**GitHub 是应用源码和版本 Tag 的唯一来源。** [内部 GitLab](http://git.d5techs.com.cn/Beings/beings-desktop) 只保存 CI 配置、发布脚本及机器/私有接口接入说明，不维护应用源码。GitHub 不运行 Actions，也不通过新流程创建二进制 Release。

## 发布入口

1. 在 GitHub 源码仓库更新版本及发布说明：`npm version X.Y.Z --no-git-tag-version` 同步 package/lockfile。
2. 将修改合入 `main`，在已验证的 main 提交上创建 `vX.Y.Z`，推送到 GitHub。
3. GitLab main 的定时或手动任务检查 GitHub 新 Tag，校验源码版本和 main 主线归属。
4. GitLab 自动创建同名内部 CI Tag 来触发发布。GitHub Tag 指向应用源码，GitLab 内部 Tag 指向 CI 配置；两个仓库不要求相同提交，也不会反向创建 GitHub Tag。
5. GitLab 记录源码 SHA 和 Tag 对象，临时检出对应 GitHub 源码、初始化子模块，完成测试、构建、公证、产物汇总和私有 OSS 发布。

只接受 `vX.Y.Z` 正式版本，必须与 Tag 提交内的 `package.json` 和 `package-lock.json` 一致。源码提交必须属于 GitHub main 的 first-parent 历史；未合并分支或只经第二父链合入的 feature 提交不作为发布点。已有 Tag 不移动；失败重试沿用已固定的源码。

Tag 不属于分支，“main 限制”由 CI 校验提交历史实现，错误 Tag 即使创建成功也不能进入发布。两端 Tag 保护规则用于限制创建/修改权限。GitHub Tag 由维护者创建；不要在 GitLab 手工定义应用版本。

## 构建与上传配置

GitLab 仓库的 README 记录 `.gitlab-ci.yml`、控制/Apple Silicon/Intel Mac/Windows/OSS Runner 标签，以及私有公证、上传适配器协议。

- `RELEASE_BUILD_ENABLED` 和 `RELEASE_UPLOAD_ENABLED` 默认关闭，待 Runner、签名凭据和私有接口就绪后启用。
- Mac 使用已有 Forge 签名逻辑，私有公证适配器完成 app、DMG 的公证/staple 并重新制作 ZIP。最终包验证后才生成摘要。
- OSS 先上传完整版本，再登记最新版本；接口地址和认证留在 GitLab 私有配置中，不进入源码或安装包。
- GitHub Tag 检查由 GitLab 计划任务轮询，也可手动运行 main 流水线立即检查；没有 GitHub Actions 转发。

客户端当前仍使用 GitHub Release API 检查和下载更新。OSS 上传入口预留不等于客户端已经切换下载源；下载域名和清单协议确定后，应在本源码仓库单独实现。
