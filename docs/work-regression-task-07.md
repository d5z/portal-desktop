# TASK-07 · Things 核心回归

## 环境与范围

- 分支 `task/things-core-regression`，验收起点 `754fd66`，功能修复 `e2b733b67ae908ae6d5965ce7f31453a97ca554a`。起点汇合了 TASK-01 到 TASK-06。Heart Portal 子模块为 `96cb3ccbca052ac5b41d5b8db4b80a4142463824`。
- macOS 27.3（26C5035r，arm64），Portal Desktop 0.1.18，Electron 44.2.0，Node 22.23.3。客户端使用独立临时 profile。运行使用新建的测试 Goal、Project、Task、Subtask、两组 Scene、原生会话和归档文件。
- **E** 为实际 Electron 客户端与真实本地 Work 业务处理器，使用测试 Keychain，模型及执行器按用例注入。**P** 为实际本地 Rust Portal、原生 Subagent 和 Pi 0.65.2，模型响应与 Heart relay 走本机测试服务。**C** 为已认证的实际 Codex 0.171.0 App Server，经实际 WorkNetwork、CodexAdapter 运行。**M** 为实际 Rust MCP relay、已鉴权 Desktop 业务入口和 Electron。**V** 为 Vitest 中的业务或适配器测试，外部依赖按用例注入。**H** 为线上 Heart。
- 未连接线上 Heart，未改动真实用户任务及文件。Codex 使用当前认证在测试目录创建了新的会话，真实执行及历史留在 Codex。测试报告中省略会话标识和临时文件绝对路径。

## 实际 Bug

### W07-B01 · 原生续跑期间可结案

- **复现**：启动关联的 Codex Session，等待 Things 收到本轮结果。直接在 Codex 中向同一 Session 发起下一轮。在原生状态为 running 时，从 Things 修改 Task 为完成或取消。
- **预期与实际**：运行中应保持 Task 并提示等待。修复前，普通 PATCH、批量状态更新和看板排序三个入口均返回 200。
- **根因**：[work-network.ts](../desktop/main/portal/work-network.ts) 的 `checkClose` 使用 Things 已保存的派发和运行数据。原生客户端直接续跑时，没有对应的 Things 待收回执。
- **局部修复**：结案时读取已关联原生会话的当前运行状态，统一用于编辑、批量、排序和验收写入。存量派发、版本校验和分项验收仍使用现有逻辑。修改文件为 `desktop/main/portal/work-network.ts` 与 `tests/work.test.ts`。
- **前后验证**：[三个回归用例](../tests/work.test.ts)修复前均因收到 200 失败，修复后均收到 409 并通过。真实 Codex 在同一轮运行中收到 409，确认该轮结束后返回成功并保存 cancelled。修复提交 `e2b733b67ae908ae6d5965ce7f31453a97ca554a`。

## 实际状态与审核规则

[WorkNetwork](../desktop/main/portal/work-network.ts) 的 `stageForResult` 将已开始且未收到终态回执的运行视为进行中。成功回执通常进入待审核，取消回执进入已取消，失败、超时等进入已阻塞并保留原因。`applyRunOutcome` 允许已有自动审核规则按同一工作结果和当前任务、目标版本直接结案。审核退回进入已阻塞，可对原任务返工。

`checkClose` 拒绝活动运行、未确认派发和未满足现有验收条件的结案请求。`/acceptance` 核对交付 ID、当前计划版本和待审核状态后保存验收。普通任务可手动完成、取消或重开。重开只改变任务状态，已记录的运行和成果继续可查。

## 逐项验收

PASS 涵盖对应行列出的环境和证据。生产 Heart 显示、真实 Keychain、线上权限及客户历史库在本次未验证。

| 用例编号 | 实际执行环境 | 结果 | 证据 | 关联 Bug | 修复 Commit |
| --- | --- | --- | --- | --- | --- |
| W07-01 | H | NOT RUN | 未在生产 Heart 实测开放式聊天及自然语言意图判断 | — | — |
| W07-02 | M、V | PASS | 已鉴权的 Work 创建入口仅写入普通 Task，未产生 Run 或执行目录。线上自然语言识别未测 | — | — |
| W07-03 | M、V | PASS | 普通 Task 完成、重开、取消，状态写回同一记录 | — | — |
| W07-04 | M、E | PASS | 按 ID 改标题、正文和属性，持久化仍为原对象 | — | — |
| W07-05 | M、V | PASS | 创建子项、调整和解除父级，检查原 ID 及层级 | — | — |
| W07-06 | M、E、V | PASS | 已有关联可解除，直接 Goal 关联和 Project 归属独立保存 | — | — |
| W07-07 | M、V | PASS | 真实 DELETE 入口和用户确认。默认保留无关记录及实际目录，拒绝确认时未写入 | — | — |
| W07-08 | V | PASS | 本地执行及原生客户端续跑的活动 Task 删除请求受保护 | — | — |
| W07-09 | P、C | PASS | Work 命令实际启动 Subagent / Codex 并返回可查询运行 ID。线上自然语言路由未测 | — | — |
| W07-10 | E、C | PASS | Electron 直启入口及真实 `POST /runs` 启动，真实 Codex 会话可读 | — | — |
| W07-11 | P | PASS | 仅原生 Portal / Pi 即可执行并在管理目录写入实际文件 | — | — |
| W07-12 | C | PASS | 指定 Codex 后由真实 App Server 运行，产物和会话均有原生证据 | — | — |
| W07-13 | E、V | PASS | 不可用错误和执行器替换回执经过 Work API，备用启动可重复核对同一请求 | — | — |
| W07-14 | P、C | PASS | 并行执行有不同运行 ID、目录、状态和归档文件 | — | — |
| W07-15 | C、V | PASS | 重交同一 request ID 返回同一会话，未新增原生会话 | — | — |
| W07-16 | V | PASS | 活动运行占用时，新启动请求受单活动限制 | — | — |
| W07-17 | P、V | PASS | 迟到或丢失回执按原请求恢复，确认原请求未受理后才允许新启动 | — | — |
| W07-18 | P、V | PASS | 原生失败后保留历史，明确重试保留原回执及新尝试 | — | — |
| W07-19 | C、E | PASS | 读取 Being 命令启动的真实原生历史，Electron 会话查看入口回归 | — | — |
| W07-20 | C | PASS | `POST /messages` 续聊同一 Codex 会话并完成下一轮 | — | — |
| W07-21 | C | PASS | `@work send` 在同一真实原生会话提交并完成第三轮 | — | — |
| W07-22 | P、V | PASS | 原生运行中追加、steer/拒绝、排队路径按能力处理。真实 Codex 忙碌追加手势未重测 | — | — |
| W07-23 | E、P | PASS | 客户端切换任务与 Scene 的分屏/上下文回归，原生多 Scene 各自保留运行及历史 | — | — |
| W07-24 | C、E | PASS | 回到同一 Codex 会话读取多轮历史。Electron 复用已有会话和来源 | — | — |
| W07-25 | P | PASS | 真实 Portal 按运行/Scene 停止，其他运行仍可等待或继续 | — | — |
| W07-26 | E、P、C | PASS | 收到启动回执才进入进行中，关联真实运行 ID | — | — |
| W07-27 | P、C、V | PASS | 真实成功回执进入待审核，既有自动审核可按规则直接结案 | — | — |
| W07-28 | P、E、V | PASS | 鉴权、执行失败或额度失败保留实际错误，Work 记录阻塞原因 | — | — |
| W07-29 | V、E | PASS | 项目审核规则按当前交付及版本通过，依赖项按现有规则触发 | — | — |
| W07-30 | E、V | PASS | 记录退回理由，在原任务返工，产生第二版交付 | — | — |
| W07-31 | C、E | PASS | 验收真实 Codex 产物并保留归档。Electron 分项人工验收回归 | — | — |
| W07-32 | E | PASS | 在 Electron 向看板注入拖放 DOM 事件，`/acceptance` 提交当前任务版本及交付 ID，返回 200。该场景的鼠标拖拽未验证 | — | — |
| W07-33 | E、V | PASS | 拒绝验收失效结果或旧需求版本，较早归档保持可读 | — | — |
| W07-34 | C、V | PASS | 原生 Codex 运行期间取消返回 409，结束才允许。编辑/批量/排序三个回归用例通过 | W07-B01 | `e2b733b` |
| W07-35 | M、E | PASS | 分别重开已验收的任务和已取消的任务，ID、执行历史和运行数量与之前一致 | — | — |
| W07-36 | E | PASS | 结案后 Ask 原记录保留，待处理列表移除，回答被拒绝且运行列表不变 | — | — |
| W07-37 | P、C | PASS | 两个工作结果按 Task ID、Run ID 分别关联并实际归档 | — | — |
| W07-38 | P、C | PASS | A/B 独立 Scene，真实结果使用保存时的回报来源。线上 Heart 聊天显示未验证 | — | — |
| W07-39 | P、C | PASS | 并行生成同名文件，原件路径、归档路径和文件内容分别核对 | — | — |
| W07-40 | C、E | PASS | 实际读取真实 Codex 归档字节。Electron 打开本地归档的 HTML 成果 | — | — |
| W07-41 | E、V | PASS | 返工后旧版仍有独立归档，当前版本可验收，两版内容不同 | — | — |
| W07-42 | M、V | PASS | 默认删除保留关联 Task、原生历史和目录，取消导入时也可读取原生记录 | — | — |
| W07-43 | P、V | PASS | callback busy 或通知待送达时原结果仍可读取，恢复时未重新执行工作 | — | — |
| W07-44 | E、P、C、V | PASS | Electron 续开经 Work fixture 核对活动账本，真实 Portal/Pi 和 Codex 运行期间重建 WorkNetwork 并查回原 ID，同时覆盖真实 Portal 孤儿恢复。未做带生产 Heart 的桌面进程重启 | — | — |
| W07-45 | E、P | PASS | 隔离 profile 重开后再查历史、调阅已完成归档。Portal 原生 Scene 历史按来源恢复 | — | — |
| W07-46 | P、E、V | PASS | 鉴权/连接不可用和故障回退测试能区分错误与真实成功回执 | — | — |
| W07-47 | P、V | PASS | 模拟断连或丢失回执后重查原请求及原生历史，不重复派发 | — | — |
| W07-48 | M、E、V | PASS | 切换隔离 Being 实例时旧对象不可读写，默认空间越权返回 403 | — | — |
| W07-49 | E、P、V | PASS | 旧字段与历史记录 fixture 可读取，原生 Scene 及运行历史恢复。未导入用户实际旧 profile | — | — |
| W07-50 | E、P、V | PASS | 现有定时、依赖、子项完成和审核自动化有回归，核对只触发一次 | — | — |

## 测试命令与证据索引

本地日志在工作树的 `test-results/work/task-07/`，该目录受 Git 忽略。下列命令从工作树根目录执行，Node 22 通过 `PATH=/opt/homebrew/opt/node@22/bin:$PATH` 选取。

| 命令 | 结果及日志 |
| --- | --- |
| `npm run typecheck` | PASS · `typecheck-final.log` |
| `npm test -- --silent=true` | PASS · 182 文件通过、12 跳过。1781 用例通过、38 跳过 · `vitest-final.log`。构建 Portal 前首轮孤儿进程测试失败。构建后完整复跑通过 |
| `npm run build:portal` | PASS · 构建 Rust Portal，准备随包 Node、Python、Pi |
| `npm run test:subagent-runtime` | PASS · `portal-runtime.log` · 本地真实 Portal / Pi 加确定性模型服务 |
| `node tests/subagent-runtime-native.mjs --work-default-directory` | PASS · `portal-default-directory.log` · 工作目录隔离、并行、成果、回执、运行中恢复 |
| `npm run test:portal-permissions` | PASS · `portal-permissions.log` · 实际 Portal 权限及文件系统 |
| `npm run test:client-context` | PASS · `mcp-electron.log` · Rust MCP → Desktop 鉴权接口 → Work 的 CRUD、确认及隔离 |
| `node tests/work-electron.mjs --work-default-directory` | PASS · `electron-default-directory.log` |
| `node tests/work-electron.mjs --work-manual-goal` | PASS · `electron-goal-creation.log` |
| `node tests/work-electron.mjs --work-project-rename` | PASS · `electron-project-rename.log` |
| `node tests/work-electron.mjs --work-task-goals` | PASS · `electron-goal-links.log` |
| `node tests/work-electron.mjs --work-task-progress` | PASS · `electron-progress.log` |
| `npm run test:work-plugin`、`npm run test:work-plugin-journey` | PASS · `electron-work-plugin.log`、`electron-plugin-journey.log` |
| `npm run test:work-takeover`、`npm run test:work-fallback` | PASS · `electron-takeover.log`、`electron-fallback.log` |
| `npm run test:work-journey` | PASS · `electron-book-exchange-final.log` · 九个流程检查点、拖放事件验收、关闭任务的历史 Ask、完成及取消后重开 |
| `node tests/work-electron.mjs` | PASS · `electron-default-final.log` · 校正已有断言以覆盖无目录 Project、规则清空字段、分页子任务、进度范围。全量 Electron Work 入口通过 |
| `node test-results/work/task-07/codex-live.mjs`、`node test-results/work/task-07/codex-live-guard.mjs` | PASS · `codex-live.log`、`codex-live-guard.log`。本地一次性验收脚本，使用两个合成任务和已认证 Codex |
| `npm run package` | BLOCKED · `package.log` · 缺少发布签名 `Developer ID Application: D5 Inc. (7N8XHQWCNN)` |
| `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 npm run package` | PASS · `package-local.log` · 本机 ad hoc 测试包，校验 21146 个文件及 72 个资源链接 |
| `PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN=1 PORTAL_DESKTOP_TEST_BACKGROUND=0 npm run test:portal-e2e` | PASS · `portal-packaged-local.log` · 已打包的客户端与真实本地 Portal 重连、切换 Being 及权限。首次默认 Keychain 运行等待系统验证，使用测试 Keychain 完成独立复跑 |

## 测试和报告文件

- [tests/work-electron.mjs](../tests/work-electron.mjs) 更新四组前序功能已改变的断言，同时保留任务列表数量、取消操作和实际请求的检查。
- [tests/support/work-book-exchange.mjs](../tests/support/work-book-exchange.mjs) 覆盖看板拖放触发验收、关闭后的 Ask 和重开任务。测试仍调用真实本地 Work 业务接口。
- 本报告记录每个用例的证据环境和覆盖边界。日志与一次性 Codex 探针留在本机忽略目录。

## 遗留验证

- 线上 Heart 的自然语言意图识别、远端回报及对话呈现。本地测试只覆盖实际 Work 命令入口、Scene 路由和可控 relay。
- 正式签名、真实 macOS Keychain 和登录服务、Windows 以及现有用户数据升级。macOS 测试包只用于隔离验收，未安装替换日常客户端。
- 未接入第二个实际外部执行器。真实外部执行检查使用 Codex。实际强制杀掉连接线上 Heart 的桌面客户端后恢复在途任务，仍需隔离线上账号执行。
