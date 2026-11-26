# NOTES-ui · work 板块界面重做

每条三段：**哪一条** / **冲突在哪** / **建议**。凡写「现状」的，就是这次提交里实际的做法。

## A. 验收命令在本机的实际情况

### A1. `npx vitest run` 全绿
- 冲突：改动前的干净工作树上就有 2 个失败，改动后还是这 2 个，没有新增。
  - `tests/mac-signature.test.ts`：`ENOENT … heart-portal/scripts/package-portal-macos.py`。`heart-portal` 子模块没初始化（`git submodule status` 前缀是 `-`）。
  - `tests/portal-orphan.test.ts`：`expected NaN to be greater than 1`。它要启动 `resources/heart-portal`，这个二进制被 `.gitignore` 忽略，本机没有。
- 现状：没动这两个测试。改动前 `2 failed | 1659 passed`，改动后 `2 failed | 1690 passed`（多出的 31 个是 `tests/work-ui.test.ts`）。
- 建议：验收机上先 `git submodule update --init` 并放好 `resources/heart-portal` 再跑；或按「不新增失败」验收。

### A2. `npm run test:workspace-ui`（SPEC-ui §9）
- 冲突：改动前就失败：`tests/workspace-layout.mjs:654` 等 `heading 'glm-5.3'` 超时。改动后停在同一行。这个脚本不涉及 work 板块。
- 现状：没动。
- 建议：单独修；不算在这次界面验收里。

### A3. `npm run build:web` 是验收通道
- 冲突：`build:web` 原来只打包 `web/index.html` 和 `web/chat.html`，里面没有 work 板块。SPEC-ui 又写「只改 `desktop/renderer/` 下的 work 相关文件」。
- 现状：加了评审入口 `web/work.html` + `web/work.tsx`，并在 `vite.web.config.mjs` 的 `input` 里加一行。它挂的是桌面端同一个 `WorkBoard` 组件；请求必然失败，所以直接显示样例。构建后打开 `/work.html`，右上角可切深浅色。
- 建议：验收完如不想保留，删这两个文件和那一行即可，别处不依赖它。
- 没覆盖到的：桌面端外壳 `work.tsx`、单次执行的对话页 `work-session.tsx`、长期目标面板、自动规则设置，这四处只过了 typecheck 和渲染测试，**没有在真实 Electron 里看过**。

### A4. `tests/work-electron.mjs`
- 冲突：这个脚本（1618 行，不在 `npm` 脚本和 `vitest` 里）有 39 处断言旧界面的文字和结构（看板、旧状态词等），旧界面没了它就跑不过。
- 现状：没动。
- 建议：后端合并后按新界面重写，或删掉。

## B. 契约与隔离

### B1. `work-view.ts` 隔离
- 做到了：`WorkOwner / WorkSource / WorkWaiting / WorkCriterion / WorkVerdict / WorkDecision / WorkEvent / WorkUiState` 以及 `workUiState()`、`workNextActor()` 只从 `models/work-view.ts` 引；`tests/work-ui.test.ts` 有一条断言扫源码保证这一点。
- 要说明的一点：改动前就有的文件（`work-goals.tsx`、`work-automation.tsx`、`work-model-picker.tsx`、`models/work.ts`、`models/work-executors.ts`、`hooks/use-chat-bridge.ts`）仍直接从 `shared/work` 引**原有**类型（`WorkGoal`、`WorkRule` 等），没改它们的 import。
- 合并时：把 `work-view.ts` 里的类型和两个函数换成从 `shared/work` 转出；文件里另外三个名字 `WorkItemAdditions`、`WorkDataAdditions`、`WorkViewItem` 要保留导出（合并后 `WorkViewItem` 就是 `WorkItem`）。

### B2. 「界面只消费后端推导出的 `uiState` / `nextActor`」（SPEC-ui 开头）对「在 `work-view.ts` 里实现两个纯函数」（任务说明）
- 冲突：前者要读后端返回的字段，后者要前端自己算。
- 现状：按任务说明，在 `work-view.ts` 里算；全界面只有 `models/work-board.ts` 的 `workTaskView()` 一处调用，组件只读结果。没读 `item.uiState` / `item.nextActor`。
- 建议：合并后二选一——继续调 shared 的同一个函数（零改动），或改成读后端字段（只改 `workTaskView()` 两行）。

### B3. 两个函数的签名是推出来的
- 冲突：SPEC-backend §2 只有文字（「输入 item + 该 item 的运行 + 判定 + 等待」），没有签名。
- 现状：`workUiState(item, runs = [], verdicts = [], waiting = item.waiting)`、`workNextActor(item)`。§2 的八条规则没有一条用到判定，所以 `verdicts` 参数目前没被读。
- 建议：后端签名不同的话，只需改 `work-view.ts` 和 `workTaskView()` 的一次调用。

### B4. 「有交付但未验收」（§2 第 7 条）怎么判
- 冲突：契约没说「已验收」记在哪。
- 现状：最新成果版本号（`latestDelivery.version`，没有就取 `executions` 里最大的）不等于原有字段 `acceptedDeliveryVersion`，就算未验收。
- 建议：后端确认用哪个字段。

### B5. `workNextActor` 的规则
- 冲突：SPEC-backend 只给了返回值，没给规则。
- 现状：跟 §2 同序——已取消/已做完 → `nobody`；等你决定、等授权、等你检查 → `you`；等外部、等资源 → `nobody`；有执行在跑 → 负责人是 Being 则 `being`，否则 `executor`；有成果没检查 → `you`；其余看负责人（人 → `you`，待认领或没负责人 → `nobody`）。
- 建议：后端按这个实现，或给出规则我来对齐。

### B6. 逐条证据从哪读
- 冲突：SPEC-backend §4 只有写判定的接口，快照里只追加了 `verdictSummary`（计数）。界面每条要显示证据和历史，需要判定明细。
- 现状：读快照里的 `verdicts`（§1「WorkData 上新增」有这个字段）。后端不带的话，「检查」里每条都显示「待看」、没有证据。
- 建议：快照带上 `verdicts`，或加 `GET /api/work/items/:id/verdicts`。

### B7. 「非目标」没有后端字段
- 冲突：SPEC-ui §3 要显示非目标，SPEC-backend §1 没有这个字段。
- 现状：界面读写可选字段 `nonGoals: string[]`（类型 `WorkBoardItem` 上加的，不在 `work-view.ts` 里）。后端不认时，写入会被丢掉，读出来是空，界面显示「没写」。
- 建议：后端在 `WorkItem` 上加 `nonGoals?: string[]`。

### B8. 「为什么该我动」
- 冲突：SPEC-ui §2 说这句话「来自后端」，后端契约里没有这个字段。
- 现状：在 `workTaskView()` 一处按 等待类型 + 待定的决定数 + 成果版本 拼出来（「有一条决定等你」「第 2 版成果等你逐条看」「这件事现在在你手上」等）。
- 建议：后端加一个 `why` 字段；加了之后删掉这段拼句。

### B9. 来源标签「外部回执」
- 冲突：SPEC-backend `workSources.external_receipt = '外部回执'`，SPEC-ui §3 第 7 条也这么写；但「回执」在 SPEC-ui §0 的禁词表里。
- 现状：`work-view.ts` 原样保留后端的词；界面用 `work-board.ts` 里的 `workSourceLabels`，显示「外部系统返回」。
- 建议：后端把这个标签改掉，界面就可以直接用 `workSources`。同理，`workEventTypes` 的中文标签界面没用（界面显示的是事件自带的 `title`）。

### B10. 已读 / 未读
- 冲突：`WorkEvent.readAt` 注释是「谁读过」，但只有一个时间戳，不知道是谁读的；`POST events/read` 也不带读者。
- 现状：别人写的动态，打开任务时界面调 `events/read` 标已读；每条动态后面显示「已读 + 时间」或「未读」，你自己发的在没被读时显示「已发出 · 未读」。全看 `readAt` 有没有值。
- 建议：后端说明 `readAt` 是「任务负责人读过」还是「任何人读过」。

### B11. 决定之后「怎么改主意」
- 冲突：SPEC-ui §5 要留「怎么改主意」，后端没说已定的决定能不能再 `decide`。
- 现状：折叠后的结论行有「怎么改主意」按钮，点开重新显示选项，再选一次就再调一次 `decide`。
- 建议：后端允许对已定的决定重复 `decide`（并写一条动态）；不允许的话返回的原因会原样显示在报错里。

### B12. 派任务要连调四个接口
- 冲突：确认卡上的 谁来做 / 怎么算做完 / 工作目录 在后端分属 `POST items`、`items/:id/owner`、`items/:id/criteria`（每条一次）、`items/:id/runs`，不是一次原子操作。
- 现状：依次调用。中途失败时报错写明停在哪一步（如「任务建好了，但『怎么算做完』没有写全」）和下一步去哪补。
- 建议：后端让 `POST items` 直接接受 `owner`、`criteria`、`workdirPolicy`。

### B13. 交接后要不要自动开始
- 冲突：后端没说把任务交给执行器之后会不会自己开始跑。SPEC-ui §3 的详情里也没有「开始」按钮。
- 现状：详情头部保留了「开始执行 / 再执行一轮」（负责人是执行器、当前没在跑、状态是在做或等你检查时出现），否则交接给执行器之后没有任何办法让它动。
- 建议：后端定下来；如果交接即开始，就删掉这个按钮。

### B14. 留言接口
- 冲突：SPEC-backend §4 没有留言接口，但事件类型里有 `note_added`。
- 现状：用原有的 `POST items/:id/notes`（body `{ value }`）。假定后端会在这里写一条 `note_added` 动态；不写的话留言只出现在「这一路做过什么」下面，不在动态里。
- 建议：后端确认。

## C. 界面设计上按字面做、但结果可能不是你要的

### C1. 待认领且没人在跑的任务显示「在做」
- 冲突：§2 第 8 条「其他 → `doing`」。一个没人认领、也没有执行的任务，状态词是「在做」。
- 现状：照 §2，没改。它不出现在「在做」视图（那个视图要求有执行在跑），只在「待认领」和「全部」里，卡片上负责人写「待认领」。
- 建议：§2 增加一条，或确认就这样。

### C2. 退回一条之后状态仍是「等你检查」
- 冲突：§2 没有「被退回」对应的状态。退回后，在执行器交出下一版之前，任务一直算「等你检查」、留在「该我动」。
- 现状：照 §2。退回的那条在「检查」里显示「退回」和证据。
- 建议：退回后由后端清掉 `human_check` 等待并开下一轮，或者 §2 加规则。

### C3. 没有 `owner` 的旧任务
- 冲突：`owner` 是可选的，旧数据没有。「待认领」的定义是 `owner.kind === 'unclaimed'`。
- 现状：没有 `owner` 的任务不算待认领，负责人处写「没记负责人」，点开可以交接。
- 建议：后端迁移时给旧任务补 `owner`（有 `executor` 的记成执行器，否则待认领）。

### C4. 「全部」的范围
- 冲突：§1 写「其余 + 筛选」，又写「已完成和已取消用『全部』里的状态筛选看」。「其余」字面是前三个视图之外的任务。
- 现状：「全部」默认列出所有没做完的任务（含前三个视图里的），按该谁动排序；状态筛选可选六个状态词，另有负责人、项目两个筛选。
- 建议：确认；要严格的「其余」只需改 `workViewTasks()` 的一个条件。

### C5. 验收标准有新旧两处
- 冲突：原有字段 `acceptanceCriteria: string[]`（可改）和新的 `criteria: WorkCriterion[]`（只加不改）并存。
- 现状：界面只读写 `criteria`。旧任务只有 `acceptanceCriteria` 的，「要做什么」里显示为空，「检查」里没有行。
- 建议：后端迁移时把旧的转成 `criteria`。

### C6. 单次执行怎么结束的，用什么词
- 冲突：§0 规定状态词只有六个，旧词（执行失败、已中断、已超时…）不许出现。但「这一路做过什么」里每一轮确实有不同的结局，需要说清。
- 现状：用描述句而不是状态词：`交了第 N 版成果` / `没做成，没有交成果` / `被打断了，没有交成果` / `超过了时限…` / `用完了额度…`（`workRoundEnd`）。这是界面按执行的原始结果翻译的，不经过 `workUiState()`。
- 建议：确认这算不算「前端自己翻译状态」。如果算，需要后端给每轮执行一句结局。

### C7. 「一句话派任务」的结构化是本地规则
- 冲突：§4.1 写「系统补成结构化任务」，没说谁来补。
- 现状：前端用几条正则从句子里找 谁（开头的名字）、做什么、做到什么算完（「做到 / 要求 / 直到 / …算完」之后的部分）、项目（句中出现项目名）。找不到的留空并在确认卡上高亮，不猜。
- 建议：要更聪明的话由后端或 Being 来补，确认卡不用变。

### C8. 交接记录
- 冲突：`ownerHistory` 没说是否包含当前负责人。
- 现状：按「每次换负责人追加一条」理解，最后一条就是当前负责人；「前一个人做到哪了」在样例里取交接前最后一条动态的标题，真实数据里由后端的 `owner_changed` 动态给出。
- 建议：后端确认，并在 `owner_changed` 的 `detail` 里写前一个人做到哪。

### C9. 部分读不到时不换样例
- 冲突：任务说明要求「请求失败时用样例数据渲染」。但如果任务列表读到了、只是动态和决定读不到，换成样例会把真实任务藏起来。
- 现状：任务列表读不到 → 样例 + 顶部说明；任务列表读到了但动态 / 决定读不到 → 保留真实任务，顶部一行说明，另给「看样例」按钮。**现在后端只有旧接口，所以在真实客户端里你会看到第二种**：真实任务 + 这行提示，决定卡和动态是空的。
- 建议：确认；要一律换样例只需改 `sync()` 的一个分支。

### C10. 报错里不出现接口路径
- 冲突：§8 要说「为什么」，最准确的原因是哪个接口返回了什么；但路径里有 `items`、`verdicts`、`run` 这些禁词。
- 现状：用中文名指代接口（「动态」「决定」「交接」「检查」…）加状态码，后端返回的 `error.message` 原样带上。
- 建议：后端的 `error.message` 也别带禁词，否则会原样出现在界面上。

### C11. 原有模型层的报错文案
- 冲突：`models/work.ts` 里原有的 `请重启客户端后重试`、`Work 请求失败（…）` 不符合 §8，并且会经 `work.error` / `syncError` 显示在界面上。这个文件同时被后端任务依赖的数据层使用。
- 现状：没改这些文案（只删了一个不再用的旧状态词表 `workStatus`）。界面给它们套了三要素的壳（发生了什么 + 这句原因 + 下一步）。
- 建议：后端合并后一起改掉。

## D. 让位的旧功能

SPEC-ui 写旧面板结构（sessions / items / results / goals）让位，但没逐项说旧功能的去留。下面是实际处理，**其中「移除入口」的几项是能力减少，需要你确认**。

| 旧功能 | 现状 |
|---|---|
| 看板 / 表格 / 泳道、保存视图、批量改阶段、拖动排序 | 移除（`work-items.tsx` 已删） |
| 结果收件箱（results 面板） | 移除；成果在任务详情「现在的成果」里看 |
| 左侧项目树、会话总览列表、搜索、右键菜单 | 移除 |
| 优先级、标签、截止日期、子任务 | 界面上没有入口了；数据还在，「改一改」保存时原样带回 |
| 阶段（待规划 / 待办 / 进行中 / 待审核…） | 界面不显示、不能手改；只能通过 标记完成 / 取消任务 改变 |
| 不建任务直接开一次执行、导入 / 同步、执行器连接、添加项目目录 | 保留，收进顶部「更多」 |
| 长期目标（goals） | 不再占一级入口：任务详情「要做什么」里显示「为什么做」；管理页收进「更多 → 长期目标」 |
| 任务的自动规则（交了成果自动复查、到时候自动开始） | 保留，在任务详情末尾「更多设置」 |
| 项目的自动规则 | 保留，在「全部」按项目筛选后出现 |
| 让 Being 一起看、分享状态给其他 Being、复制链接、删除任务 | 保留，在任务详情「更多」 |

其他：

- **新增了「改一改」**（标题 / 目标 / 非目标 / 补充说明）。SPEC-ui 没提编辑，但删掉旧编辑器后任务就改不了了。验收标准不在这里改，只能加。
- **`subagent-tasks.tsx` 没改**。它是聊天侧的子任务面板，`tests/subagent-task-panel.test.ts` 断言它现有的文字（含旧状态词）。改它会让现有测试挂。建议单独一步处理。
- **`work-agent-settings.tsx` 改了一句说明**（「已在运行的任务」→「已经在做的任务」），因为「运行」不能不带解释地出现。
- **目标面板、自动规则、状态分享的文案**跟着换了词（进行中 → 在做、交付 → 成果、运行 → 这次执行 等），逻辑没动。
- **会话页的一个门控仍读 `item.stage === 'in_progress'`**（上一轮的成果还在收的时候不让继续发）。这是行为判断，不是状态显示。给 Being 的草稿链接也仍带 `stage`，聊天侧的指令解析要用。
- **`work.module.scss` 做了机械清理**：删掉不再被任何组件引用的规则（2574 行 → 1337 行），没改留下的规则。
- **断线补齐的「上次看到哪」记在 `localStorage`**（`beings:work-seen:<endpoint>`）。第一次打开没有记录，不提示。

## E. 文档

- SPEC-ui 开头引用的 `DESIGN.md` 第十四节与附录 A：仓库里的 `DESIGN.md` 不是那一份（没有第十四节和附录 A）。术语对照按 SPEC-ui §0 第 3 条的六个词做。
- SPEC-ui §10 写取舍进 `SPEC-NOTES-ui.md`；按任务说明写在本文件 `NOTES-ui.md`。
- SPEC-ui 写「后端第一批（`bec93c5a`）完成后再开工」「后端已交付」；本分支上没有这个提交，`desktop/shared/work.ts` 里也没有新类型。按任务说明用 `work-view.ts` 隔离后先做。
