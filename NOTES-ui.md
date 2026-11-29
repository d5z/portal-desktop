# NOTES-ui · work 板块界面重做

每条三段：**哪一条** / **冲突在哪** / **建议**。凡写「现状」的，就是这次提交里实际的做法。

写到一半发现后端其实已经在另一个分支 `feat/task-v1`（工作树 `../portal-desktop`，`396718f`）上，和 SPEC-backend 有出入。我只读了它，没改；并在一个临时工作树里把两个分支合起来试了一遍（没提交，已删）。下面标「实测」的都来自那次试合并。

## A. 验收命令在本机的实际情况

### A1. `npx vitest run` 全绿 —— 做不到，有 1 个与界面无关的失败
- 冲突：改动前的干净工作树上有 2 个失败，都和 work 界面无关：
  - `tests/mac-signature.test.ts`：`ENOENT … heart-portal/scripts/package-portal-macos.py`（当时这个文件不在）。
  - `tests/portal-orphan.test.ts`：`expected NaN to be greater than 1`（它要启动 `resources/heart-portal`，当时这个二进制不在）。
- 中途环境变了：04:23 左右 `heart-portal/scripts/package-portal-macos.py` 和 `resources/heart-portal` 出现在工作区里（都是 git 不跟踪的文件，不是我的命令放的）。之后 `mac-signature` 通过；`portal-orphan` 仍失败，报错变成 `RuntimeError: Portal identity changed`（`desktop/main/portal/background.ts`，原生进程身份校验），单独重跑也一样。
- 现状：没动这两个测试，也没碰 `desktop/main/`。最后一次全量：`1 failed | 1691 passed | 35 skipped`，失败的只有 `portal-orphan` 那一个；`tests/work-ui.test.ts` 的 31 个全过。
- 建议：`portal-orphan` 由后端 / 打包那边看；界面按「不新增失败」验收。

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

### B1. `work-view.ts` 隔离：合并时只换这一个文件
- 现状（合并后，`4126dd5`）：`work-view.ts` 已经改成转出。里面没有自己的类型，也没有自己的 `workUiState()` / `workNextActor()`：契约的类型、词表和 `workUiState` / `workNextActor` / `workStateReason` / `workFailedRuns` 全部从 `desktop/shared/work` 原样转出，本文件只剩三个别名（`WorkItemAdditions`、`WorkDataAdditions`、`WorkViewItem = WorkItem`）。状态、该谁动、理由只由 `shared/work.ts` 的 `workState()` 推导，后端跑的是同一个函数。
- 现状（合并后）：`tests/work-ui.test.ts` 的「is derived in one place」扫源码守三件事：`work-view.ts` 里不能出现函数；界面其他文件不能直接从 `shared/work` 引契约里的名字；调用这三个推导函数的只有 `models/work-board.ts`。
- 下面三条是合并前写的，留作记录。其中「把 `work-view.ts` 整个换成下面这样」这条建议：**已处理 · ead0ea8 之后**（实际文件比下面这段多转出 `workStateReason`、`workFailedRuns`）。
- 做到了：`WorkOwner / WorkSource / WorkWaiting / WorkCriterion / WorkVerdict / WorkDecision / WorkEvent / WorkUiState` 以及 `workUiState()`、`workNextActor()` 只从 `models/work-view.ts` 引；`tests/work-ui.test.ts` 有一条断言扫源码保证这一点。
- 实测：`git merge feat/task-v1` 无冲突（后端没碰 `desktop/renderer/`）。合并后把 `work-view.ts` 整个换成下面这样，其余文件不动：`tsc --noEmit` exit 0，`tests/work-ui.test.ts` 31 个全过，后端的 `work-ui-state` / `work-decisions` 测试也过。

  ```ts
  import type { WorkDecision, WorkEvent, WorkItem, WorkVerdict } from '../../../shared/work';
  export type {
    WorkAssignee, WorkDeliveryFile, WorkExecutionVersion, WorkGoal, WorkItem, WorkItemFields, WorkModelSelection, WorkResult,
    WorkOwner, WorkOwnerKind, WorkSource, WorkWaiting, WorkWaitingKind, WorkDeliveryRef, WorkCriterion, WorkVerdict, WorkVerdictResult,
    WorkDecision, WorkDecisionOption, WorkDecisionStatus, WorkEvent, WorkEventType, WorkEventActor, WorkEventCause, WorkUiState, WorkNextActor, WorkStateInput,
  } from '../../../shared/work';
  export {
    workOwnerKinds, workSources, workWaitingKinds, workVerdictResults, workDecisionStatus, workEventTypes, workUiStates,
    workUiState, workNextActor,
  } from '../../../shared/work';
  export type WorkItemAdditions = Pick<WorkItem, 'owner' | 'ownerHistory' | 'waiting' | 'criteria' | 'lastSource' | 'latestDelivery' | 'workdirPolicy'>;
  export interface WorkDataAdditions { events?: WorkEvent[]; decisions?: WorkDecision[]; verdicts?: WorkVerdict[]; eventSeq?: number }
  export type WorkViewItem = WorkItem;
  ```
- 要说明的两点：
  - 这是「能编译、测试能过」，不是「功能都通」。合并后还缺的见 B6、B7、B11、C8。
  - 改动前就有的文件（`work-goals.tsx`、`work-automation.tsx`、`work-model-picker.tsx`、`models/work.ts`、`models/work-executors.ts`、`hooks/use-chat-bridge.ts`）仍直接从 `shared/work` 引**原有**类型（`WorkGoal`、`WorkRule` 等），没改它们的 import。

### B2. 「界面只消费后端推导出的 `uiState` / `nextActor`」（SPEC-ui 开头）对「在 `work-view.ts` 里实现两个纯函数」（任务说明）
- 冲突：前者要读后端返回的字段，后者要前端自己算。
- 现状：按任务说明，在 `work-view.ts` 里算；全界面只有 `models/work-board.ts` 的 `workTaskView()` 一处调用，组件只读结果。没读 `item.uiState` / `item.nextActor`。
- 实测：后端每个任务都返回了 `uiState`、`nextActor`、`stateReason`，而且它算的时候知道的比界面多（正在启动的那一轮算排队中、迟到的执行不算、失败的那轮带执行器的原始报错）。合并后界面用同一个函数重算，输入是界面自己手里的执行列表，**两边结果可能不一致**。
- 建议：合并后把 `workTaskView()` 里的两次调用改成读 `item.uiState` / `item.nextActor`（两行）。这和「状态只由 `workUiState()` 推导」不矛盾——推导仍只在那个函数里，只是在后端跑。

### B3. 两个函数的签名
- 冲突：SPEC-backend §2 只有文字（「输入 item + 该 item 的运行 + 判定 + 等待」），没有签名。我最初按位置参数写的 `workUiState(item, runs, verdicts, waiting)`，试合并时编译不过。
- 现状：已改成后端实际的形状 `workUiState(item, { runs, verdicts, waiting }?)`、`workNextActor(item, { runs, verdicts, waiting }?)`，并导出 `WorkStateInput`。执行按开始时间从早到晚传入（后端用最后一轮判断是否失败）。
- 规则本身仍按 SPEC-backend §2 的八条写，没有照抄后端多出来的规则（见 B4）。

### B4. 后端的推导规则比 SPEC-backend §2 多三条
- 冲突（实测，`desktop/shared/work.ts` 的 `workState()`）：
  1. 最近一轮执行失败 / 超时 / 额度用完 / 被打断，且没有更新的一轮 → `waiting_you`（§2 里没有，按 §2 是「在做」）。
  2. 最新成果的每条检查都通过了 → `waiting_you`「全部检查已通过，等你确认完成」（按 §2 是「等你检查」）。
  3. 最新成果有被退回的、没有待看的 → `doing`「第 N 条被退回，等重做」（按 §2 是「等你检查」）。
  另外「已验收」后端也是用 `acceptedDeliveryVersion` 判的，和我的做法一致。
- 现状：`work-view.ts` 按任务说明只实现 §2 的八条。所以**合并前**界面上这三种情况显示的状态词和合并后不同。样例的八个任务一开始都不在这三种情况里（试合并时测试全过）；在样例里把一个任务的检查全点成通过之后，合并前显示「等你检查」，合并后显示「等你」。
- 建议：以后端为准，SPEC-backend §2 补上这三条。

### B5. `workNextActor` 的规则
- 冲突：SPEC-backend 只给了返回值，没给规则。
- 现状：跟 §2 同序——已取消 / 已做完 → `nobody`；等你决定、等授权、等你检查 → `you`；等外部、等资源 → `nobody`；有执行在跑 → `executor`；有成果没检查 → `you`；其余看负责人（人 → `you`，Being → `being`，执行器 → `executor`，待认领或没负责人 → `nobody`）。
- 实测：这几条和后端一致。后端多出来的见 B4。

### B6. 逐条证据读不到 —— 合并后「检查」会是空的
- 冲突：界面每条检查要显示判定和证据（SPEC-ui §3 第 4 条、§6）。实测后端只有写判定的接口；快照里每个任务只带 `verdictSummary`（四个数字），**不带判定明细**，也没有读判定的接口。
- 现状：界面读快照里的 `verdicts` 字段（SPEC-backend §1「WorkData 上新增」写了它）。后端不返回，所以合并后：点「通过」并填证据 → 后端记下了 → 界面刷新后那一行又回到「待看」、证据不显示；「标记完成」按钮因此一直不可点。
- 建议：后端在快照里带上 `verdicts`，或加 `GET /api/work/items/:id/verdicts`。**这是合并后第一个要补的。** 界面这边不用改（字段名对上即可）。

### B7. 「非目标」没有后端字段
- 冲突：SPEC-ui §3 要显示非目标，SPEC-backend §1 没有这个字段。
- 现状：界面读写可选字段 `nonGoals: string[]`（类型 `WorkBoardItem` 上加的，不在 `work-view.ts` 里）。后端不认时，写入会被丢掉，读出来是空，界面显示「没写」。
- 建议：后端在 `WorkItem` 上加 `nonGoals?: string[]`。

### B8. 「为什么该我动」
- 冲突：SPEC-ui §2 说这句话「来自后端」，SPEC-backend 里没有这个字段。
- 现状（合并后，`f4cd1d9`）：这句话是后端的理由。`workTaskView()` 里 `why` 取 `workStateReason()` 的句子，界面不再自己拼。只留一个例外：任务上有还没定的决定时写「有一条决定等你 / 有 N 条决定等你」，因为契约的理由不数决定。不该你动时（`nextActor !== 'you'`）不显示这句。
- 现状（合并后）：界面没有读 `item.stateReason` 这个字段，而是用同一个函数、拿界面手里的执行列表和检查结果重算一遍。两边输入不同时结果可能不同，这一点和 B2 一样，没动。
- 现状（第三轮）：执行没成的那句是「上一轮失败 / 超时 / 预算用尽 / 中断：…」（原来是「最近一次执行…」，子串撞退役词「执行失败」「执行中」，改的是后端措辞，词表和测试都没豁免）。
- 边界（第三轮）：这句话冒号前的「上一轮…」和没有报错时的「执行器没有给出错误信息」是我们自己的话，禁词扫描管得到，`tests/work-ui.test.ts` 把四种结局逐句过两张表；冒号后面的报错是执行器的原话，扫描管不到，里面可能有任何词。界面对它不改写、不截断，只用引用样式（`<q>`，「」由样式加，不进文字）把它和我们的话分开——卡片上的理由、详情头部的理由、「这一路做过什么」里那一轮的报错，三处都是这样。
- 下面三条是合并前写的，留作记录。
- 合并前的现状：在 `workTaskView()` 一处按 等待类型 + 待定的决定数 + 成果版本 拼出来（「有一条决定等你」「第 2 版成果等你逐条看」「这件事现在在你手上」等）。
- 实测：后端已经有了——每个任务返回 `stateReason`，另有 `workStateReason()`。
- 建议：合并后把这段拼句换成读 `item.stateReason`（改 `workTaskView()` 里 `why` 那几行）。**已处理 · ead0ea8 之后**（换成的是调用 `workStateReason()`，不是读字段，见上）。

### B9. 来源标签「外部回执」
- 冲突：SPEC-backend `workSources.external_receipt = '外部回执'`，SPEC-ui §3 第 7 条也这么写；但「回执」在 SPEC-ui §0 的禁词表里。
- 现状：`work-view.ts` 原样保留后端的词；界面用 `work-board.ts` 里的 `workSourceLabels`，显示「外部系统返回」（S7a 起四个来源都换成短名：做的人自己说的 / 核对过的 / 人确认的 / 系统记下的）。
- 建议：后端把这个标签改掉，界面就可以直接用 `workSources`。同理，`workEventTypes` 的中文标签界面没用（界面显示的是事件自带的 `title`）。

### B10. 已读 / 未读
- 冲突：SPEC-backend 里 `WorkEvent.readAt` 注释是「谁读过」，只有一个时间戳。
- 现状（合并后，`ead0ea8`）：一条动态有两个时间戳。`readAt` 是人读过，`beingReadAt` 是 Being 读过。
  - 你自己写的动态（`actor.kind === 'human'`）看 `beingReadAt`：有值显示「对方已读 + 时间」，没有显示「已发出 · 未读」。你自己的 `readAt` 对它不算数。
  - 其他人写的动态看 `readAt`：「已读 + 时间」或「未读」。Being 读没读过对它不算数。
  - 左边的未读标记（`data-unread`）跟同一条规则。
  - 打开任务时，界面只把别人写的、`readAt` 还空着的动态经 `events/read` 标成已读；自己写的不标，等对方读。
- 现状（合并后）：后端这边，`events/read` 按调用者写其中一个时间戳（人写 `readAt`，Being 写 `beingReadAt`）；Being 的 `@work ack` 写 `beingReadAt`。样例里你写的动态带的是 `beingReadAt`，其中一条是留言。
- 没验：真实 Being 读过之后界面变成「对方已读」这一整条路没有端到端跑过。界面这半有渲染测试（`tests/work-ui.test.ts`「shows your own line as read once the Being has read it」），后端那半有 `tests/work-being-integration.test.ts`，两半各自通过。
- 下面三条是合并前写的，留作记录。
- 合并前的现状：别人写的动态，打开任务时界面调 `events/read` 标已读；每条动态后面显示「已读 + 时间」或「未读」，你自己发的在没被读时显示「已发出 · 未读」。全看 `readAt` 有没有值。
- 实测：后端分了两个字段——`readAt` 是人读过，`beingReadAt` 是 Being 读过。所以你自己发的留言是否「被对方读了」应该看 `beingReadAt`，现在界面看的是 `readAt`，合并后这一处会一直显示「已发出 · 未读」。
- 建议：合并后把 `work-task-detail.tsx` 里那一行对你自己发的动态改成读 `beingReadAt`（一行）。现在不能改，因为 SPEC-backend §1 的类型里没有这个字段。**已处理 · ead0ea8 之后**

### B11. 决定之后「怎么改主意」—— 后端不允许
- 冲突：SPEC-ui §5 要留「怎么改主意」。实测后端对已定的决定再 `decide` 返回 409：`这个决定已经由 X 定了：…`；已定的也不能再暂缓。
- 现状：折叠后的结论行有「怎么改主意」按钮，点开重新显示选项，再选一次就再调一次 `decide`。合并后这一步会失败，界面显示三要素报错，原因就是上面那句。
- 建议：二选一——后端允许改（追加一条动态，保留原记录）；或者界面把「怎么改主意」改成一句说明（比如「要改，开一条新决定」）。这是设计决定，我没动。

### B12. 派任务要连调四个接口
- 冲突：确认卡上的 谁来做 / 怎么算做完 / 工作目录 在后端分属 `POST items`、`items/:id/owner`、`items/:id/criteria`（每条一次）、`items/:id/runs`，不是一次原子操作。
- 现状：依次调用。中途失败时报错写明停在哪一步（如「任务建好了，但『怎么算做完』没有写全」）和下一步去哪补。
- 建议：后端让 `POST items` 直接接受 `owner`、`criteria`、`workdirPolicy`。

### B13. 交接后要不要自动开始
- 冲突：SPEC-ui §3 的详情里没有「开始」按钮。实测后端 `setOwner` 只改负责人、记一条动态，不会开始执行。
- 现状：详情头部保留了「开始执行 / 再执行一轮」（负责人是执行器、当前没在跑、状态是在做或等你检查时出现），否则交接给执行器之后没有任何办法让它动。
- 现状（第三轮）：最近一次执行没成（失败 / 超时 / 预算用尽 / 中断，即 `workFailedRuns`）时也出现，这时不看负责人是谁、也不看状态词；任务已做完或已取消、或者有一轮正在跑时不出现。判据是执行的结局（`WorkTaskView.failed`），不读理由的字面。
- 建议：确认保留；或者后端做成交给执行器即开始，那就删掉这个按钮。

### B14. 留言接口
- 冲突：SPEC-backend §4 没有留言接口，但事件类型里有 `note_added`。
- 现状：用原有的 `POST items/:id/notes`（body `{ value }`）。
- 实测：后端在这个接口里会记一条 `note_added` 动态，标题固定是「留言」，正文在 `detail`。界面动态里因此显示为「留言」+ 下面一行正文。没有问题。

## C. 界面设计上按字面做、但结果可能不是你要的

### C1. 待认领且没人在跑的任务显示「在做」
- 冲突：§2 第 8 条「其他 → `doing`」。一个没人认领、也没有执行的任务，状态词是「在做」。
- 现状：照 §2，没改。它不出现在「在做」视图（那个视图要求有执行在跑），只在「待认领」和「全部」里，卡片上负责人写「待认领」。
- 建议：§2 增加一条，或确认就这样。

### C2. 退回一条之后的状态
- 冲突：SPEC-backend §2 没有「被退回」对应的规则。按 §2，退回后任务一直算「等你检查」、留在「该我动」。
- 现状：照 §2。退回的那条在「检查」里显示「退回」和证据。
- 实测：后端已经处理了——有退回、没有待看时算「在做」，该执行器动（见 B4 第 3 条）。合并后自动按后端的来。

### C3. 没有 `owner` 的旧任务
- 冲突：`owner` 是可选的，旧数据没有。SPEC-ui §1「待认领」的定义是 `owner.kind === 'unclaimed'`。
- 现状：照 SPEC-ui 字面，没有 `owner` 的任务不算待认领，负责人处写「没记负责人」，点开可以交接。
- 实测：后端把没有 `owner` 的也当待认领（给 Being 的列表里 `!item.owner || kind === 'unclaimed'`，理由写「还没有人认领」）。两边不一致。并且合并后所有旧任务都没有 `owner`，按现状「待认领」里一个都不会有。
- 建议：以后端为准。界面改两处：`workViewTasks()` 的待认领条件、`workOwnerLabel()` 的缺省文字。等你确认再改。

### C4. 「全部」的范围
- 冲突：§1 写「其余 + 筛选」，又写「已完成和已取消用『全部』里的状态筛选看」。「其余」字面是前三个视图之外的任务。
- 现状：「全部」默认列出所有没做完的任务（含前三个视图里的），按该谁动排序；状态筛选可选六个状态词，另有负责人、项目两个筛选。
- 建议：确认；要严格的「其余」只需改 `workViewTasks()` 的一个条件。

### C5. 验收标准有新旧两处
- 冲突：原有字段 `acceptanceCriteria: string[]`（可改）和新的 `criteria: WorkCriterion[]`（只加不改）并存。
- 现状：界面只读写 `criteria`。旧任务只有 `acceptanceCriteria` 的，「要做什么」里显示为空，「检查」里没有行。
- 建议：后端迁移时把旧的转成 `criteria`。

### C5b. 没有验收标准、或没有成果的任务不能标记完成
- 冲突：SPEC-ui §6「全部通过后，『标记完成』才可点」。一条标准都没有时，「全部通过」字面上无从成立；没交过成果时也没有东西可检查。
- 现状：这两种情况「标记完成」都不可点，旁边写明要先加标准。也就是说，一件你自己随手做完的小事，要先加一条标准、交一版成果、点通过，才能做完；否则只能「取消任务」。
- 建议：确认是否要这么严。要放宽的话（没有标准时允许你直接确认做完），改 `work-checks.tsx` 里按钮的一个条件。

### C6. 单次执行怎么结束的，用什么词
- 冲突：§0 规定状态词只有六个，旧词（执行失败、已中断、已超时…）不许出现。但「这一路做过什么」里每一轮确实有不同的结局，需要说清。
- 现状：用描述句而不是状态词：`交了第 N 版成果` / `没做成，没有交成果` / `被打断了，没有交成果` / `超过了时限…` / `用完了额度…`（`workRoundEnd`）。这是界面按执行的原始结果翻译的，不经过 `workUiState()`。
- 建议：确认这算不算「前端自己翻译状态」。如果算，需要后端给每轮执行一句结局。

### C7. 「一句话派任务」的结构化是本地规则
- 冲突：§4.1 写「系统补成结构化任务」，没说谁来补。
- 现状：前端用几条正则从句子里找 谁（开头的名字）、做什么、做到什么算完（「做到 / 要求 / 直到 / …算完」之后的部分）、项目（句中出现项目名）。找不到的留空并在确认卡上高亮，不猜。
- 建议：要更聪明的话由后端或 Being 来补，确认卡不用变。

### C8. 交接记录 —— 合并后时间线上那条不够完整
- 冲突：SPEC-ui §4.2 要求交接后时间线上出现「谁交给谁、为什么、前一个人做到哪了」。
- 现状：界面原样显示后端动态的标题和补充。样例里这条写全了（`阿青交给Codex：理由` + `阿青做到：…`）。
- 实测：后端的 `owner_changed` 动态标题是 `负责人改为 X`，补充是理由。没有「从谁手里」和「前一个人做到哪了」。前一个负责人在 `ownerHistory` 里还在（处置没丢）。
- 建议：后端把这条动态写全。界面自己拼也可以（从 `ownerHistory` 找前一个人、取交接前最后一条动态），但那是界面在编后端没说过的话，我没做。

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
- SPEC-ui 写「后端第一批（`bec93c5a`）完成后再开工」「后端已交付」；仓库里没有 `bec93c5a` 这个提交，本分支的 `desktop/shared/work.ts` 里也没有新类型。任务说明说后端在「同一分支另一次提交」，实际在另一个分支 `feat/task-v1`。按任务说明用 `work-view.ts` 隔离后先做。
- 后端比 SPEC-backend 多了三种动态类型（`decision_deferred`、`work_deleted`、`run_failed_to_start`）和几个字段（`beingReadAt`、`wake`、`sceneId`）。界面显示的是动态自带的标题，不按类型查表，所以多出来的类型能正常显示。`work-view.ts` 里的类型仍是 SPEC-backend §1 的原样。

## F. 第四轮

### F1. `tests/work-electron.mjs` 删掉的断言

脚本停在重做前（`c884e5e`）。下面这些断言依赖的入口，新界面没有。等价能力改了选择器，不列在这里。

| 删掉的断言 | 为什么删 | 对应 |
|---|---|---|
| 标题栏按钮「新建任务」是 no-drag | 没有这个按钮。no-drag 改断言标题栏「更多」 | SPEC-ui §4.1；NOTES D |
| complementary「工作导航」、按钮「展开工作侧栏」「收起工作侧栏」、separator「调整工作侧栏宽度」、navigation「项目与任务会话」、按钮「展开 Town-Client」「收起 Town-Client」 | 左侧项目树没了。四个视图在 nav「任务视图」 | SPEC-ui §1；NOTES D |
| 「在 Town-Client 中新建任务」与「添加项目目录」水平中心对齐 | 项目行上的新建任务入口没了。添加目录改从「更多」进，再在「全部」的项目筛选里看 Town-Client / Design-System | SPEC-ui §4.1；NOTES D |
| 「工作对话」里「核对桌面客户端」「整理本周用户反馈」计数为 0 | 会话总览列表没了。这两次执行改从「全部」里「没有挂在任务上的执行」打开 | NOTES D |
| 会话行上的执行器图标 `data-executor`、状态词「已完成」、图标/标题/状态从左到右 | 会话总览没了。「已完成」是 §0.1 退役词 | SPEC-ui §0.1；NOTES D |
| 收起会话后焦点回到「展开工作侧栏」 | 侧栏没了。返回按钮改名「返回」，不再断言那个焦点 | NOTES D |
| 「停止工作」后「工作对话」出现「已取消」；「筛选会话状态」选 attention 后「整理本周用户反馈」计数为 0 | 停止改成「停下这一轮」，这一轮的结果在「这次执行的信息」里写「被停掉了」。会话状态筛选随列表移除 | SPEC-ui §0.1；NOTES D |
| 侧栏和项目行「让 Being 安排」，草稿匹配 `帮我在 [@Town-Client](beings://work/proj_…#project) 创建一个任务：` | 带项目链接的入口没了。看板上只留固定句 `/work 帮我创建一个任务：` | NOTES D |
| 按阶段的「让 Being 查看进度 / 评估结果 / …」，以及草稿 `…#read) 的执行情况。`、结果收件箱上的 `…#result=…) 的第 1 版结果。` | 阶段矩阵和收件箱入口没了。会话里改成「让 Being 一起看」，草稿是 `一起看看 [@标题](beings://work/<id>#read) 做得怎么样。` | SPEC-ui §0.1、§3；NOTES D |
| region「任务状态看板」、列「待规划」宽度、按钮「视图设置」「筛选与排序」、searchbox「搜索任务」、看板/表格/泳道切换、看板横向滚动和滚到待审核 | 看板、表格、泳道、搜索、筛选排序都没了 | SPEC-ui §1；NOTES D |
| 「工作对话」里每条会话的执行器图标和头像 | 会话总览没了 | NOTES D |
| 「工作对话」里「准备下次发布」计数为 0 | 未挂任务的执行现在都列在「没有挂在任务上的执行」里，排队中的也会出现。导入面板里「准备下次发布」未勾选仍在测 | NOTES D |
| 窄宽下「让 Being 安排」隐藏、「新建任务」仍可见、菜单里「新建执行会话」、菜单不超出 390px | 这些按钮没了。窄宽只断言标题可见、标题栏按钮不重叠 | SPEC-ui §4.1；NOTES D |
| 导入面板窄宽时「同步所选内容」在 y&lt;300、以及「取消当前新增选择」的尺寸 | 像素断言跟着旧面板。同步、取消新增选择、移出提示的行为还在测 | NOTES D |
| region「工作任务」、列「待办」「待审核」「已阻塞」、按钮「在「待办/待审核/已阻塞」新建任务」、dialog「新建任务」（状态 / 执行器 / 项目 / 模型 / 创建任务）、拖进待审核或已阻塞、批量更新、泳道标题 Town-Client、详情里 select「任务状态」、dialog「编辑任务」和「标签（逗号分隔）」、拖到「进行中」才开工且不发 dispatch | 旧阶段列和手改阶段没了。派任务只走确认卡 | SPEC-ui §0.1、§4.1；NOTES D |
| 「工作结果」收件箱：不出现「已送达 Being」、展开文章、表格「通过」、复制代码得到 `fixture result`、「打开执行会话」、两份 HTML 文件内容不同 | 收件箱移除。成果改在详情 region「现在的成果」里看；会话里的文件预览和图片预览还在测。复制代码、送达标记没有新入口 | SPEC-ui §3；NOTES D |
| menu「任务操作」里「让 Being 查看进度」；删除确认按钮「取消」；menu「项目操作」的「复制项目路径」「新建任务」；menu「会话操作」的「复制链接」（`beings://work/sub_report`）、「移出项目列表」「显示在项目列表」 | 右键菜单移除。删除改到详情「更多」里，确认按钮是「不删了」「确认删除」。任务「更多」里仍有「复制链接」，这条旧的会话链接断言没有改写成它 | NOTES D |
| 504 之后按钮「查询原派发」、文案「已找到原执行会话。」、重放不重复 POST | 渲染层没有「查询原派发」。SPEC-ui §4.3 的断线恢复是顶部「你不在期间的 N 条动态，已补齐」（S7a 起这一行写「有 N 条新动态」），不是这条派发回执恢复 | SPEC-ui §4.3 |
| 详情里 form「自动唤醒」、label「本轮指令」、按钮「启用一次」、文案「等待触发」、续聊带 `x-work-plan-version` | 规则还在，标题改成「到时候自动开始」，指令改成「这一轮要做什么」（NOTES D）。「启用一次」在任务没有项目时禁用。旧断言先在 Town-Client 里建任务，那条入口已按 §4.1 去掉，本轮没有再派一条挂在项目上的任务去点它 | NOTES D；SPEC-ui §4.1 |
| 「在 Town-Client 中新建任务」后用「发送消息开始工作」发出项目任务，并断言标题、描述、执行器、runs 回执 | 这条入口没了。不建任务的执行改测「直接开一次执行」 | SPEC-ui §4.1；NOTES D |

留下并改了选择器的：标题栏 drag / no-drag、执行器连接（允许执行、重新诊断、窄宽不横向溢出）、导入 / 同步、留言、交接、现在的成果、分享状态、删除任务、长期目标、直接开一次执行、执行器断线后草稿还在。另加三条：先看确认卡、确认卡上有谁来做 / 怎么算做完 / 有没有工作目录、派出前 `itemWrites` 为空。

### F2. 检查区在没有成果时

没有 `task.version` 时，顶上写后端 `work-items.ts` 那句「还没有成果，N 条检查都还没有判定」，并接上「交了第 1 版再检查。」每条标准下面不写「这一版还没有人看过这一条。」三个按钮仍禁用，按钮旁写「还没有成果可以对照。交了第 1 版再检查。」有成果但这一条还没人看时，仍写「这一版…」。`tests/work-ui.test.ts` 断言没有成果时读出的文字不含「这一版」。

第五轮改了按钮和按钮旁那句，见 G1。

### F3. `tests/workspace-layout.mjs` 等 heading「glm-5.3」

不是产品缺陷，没有改产品代码。

`npm run test:workspace-ui` 不设 `PORTAL_LAYOUT_PREVIEW`，fixture 只在 preview 分支里挂 `beingModelConfig`。模型设置实际走 `being-model-network.ts` 的 `` fetch(`beings://chat${path}`) ``。测试的 build 插件原先只替换引号字符串 `'beings://chat'`，模板字符串原样留下，请求发不出去。没有 token 时 `loadLlmConfig` 直接抛「请先保存 Being 连接。」，标题落到「尚未配置模型」，所以等不到 heading。

修在测试里：插件同时改写 `` `beings://chat${ ``；HTTP fixture 只在带 `x-portal-being-endpoint` 时返回 `/api/llm/config`、`/routes`、`/models`；打开设置前把 `hasToken` 和 endpoint 补上，关掉再还原。

打开面板、模型列表还没拉时，`h3.model-name` 用的是配置里的 id。这次实际渲染的标题是 `glm-5.3`，不是目录名 `GLM 5.3`（那个名字要点「更换」拉 `/api/llm/models` 之后才进缓存）。选择器仍是 heading exact `glm-5.3`。

## G. 第五轮

### G1. 没有成果时的形态

- 冲突：SPEC-ui §6 写「每条验收标准一行，右侧三个按钮」。没有成果时没有东西可以对照，三个按钮只能禁用；F2 的做法又在每条旁边重复一遍「交了第 1 版再检查」，两条标准的任务一屏里出现 3 次。
- 现状：没有成果（`task.version` 为 0，即 `latestDelivery` 为空）时，检查区只有三样：顶上一句「还没有成果，N 条检查都还没有判定。交了第 1 版再检查。」、标准清单（每行「第 N 条」加标准文字）、底下禁用的「标记完成」。不渲染 通过 / 退回 / 待看，不渲染每行的结果标签「待看」，也不逐条重复那句话。已取消且没交过成果的任务同样不出按钮，顶上那句不出。
- 现状：有成果时和原来一样，每行是标准、结果标签、三个按钮和这一条的说明；看旧版本时按钮仍在、仍禁用，顶上写只能对最新一版下结论。
- 没动：SPEC-ui §6 正文。那句管的是有成果的情形。节标题下的「一条一条看，每个结果都要写证据。」也没动。
- 测试：`tests/work-ui.test.ts`「lists the criteria alone when nothing has been delivered yet」断言那句只出现一次、每行只有编号和文字、按钮只剩「标记完成」，并断言交了第 1 版后三个按钮回来。`tests/work-electron.mjs` 原来断言三个按钮禁用，改成断言三个按钮不存在。

### G2. 复跑（`31d22a7` 加本轮改动）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npx vitest run` | 1 | `1 failed \| 1754 passed \| 35 skipped (1790)`，失败的只有 `tests/portal-orphan.test.ts` |
| `npm run typecheck` | 0 | |
| `npm run build:web` | 0 | |
| `node tests/work-electron.mjs` | 0 | `Work projects, persistence, delegation context, continuation, dispatch recovery and Network checks passed.` |
| `npm run test:workspace-ui` | 0 | `Workspace layout passed: …` |

`portal-orphan` 的报错原文是 `RuntimeError: Portal identity changed`（`desktop/main/portal/background.ts:29`，用例「recovers a real detached child after its owner crashes, with profile, Being and process identity checks」），和 A1 记的是同一条。把本轮改动全部 stash 掉、在干净的 `31d22a7` 上单跑这个文件，结果相同。没改这个测试，也没改 `background.ts`。

## H. 第六轮

只加了 `tests/work-electron.mjs` 里的断言和这一节。`desktop/` 没有改动。

### H1. 「再执行一轮」在真实桌面里不出现 —— 断言没写

- 冲突：ROUND6 要在真实 Electron 里断言「再执行一轮」可见、可聚焦、按下后那一轮的界面变了。按钮在真实后端的数据下不渲染，没有东西可以断言。
- 现状：`work-task-detail.tsx:74` 的条件以 `!task.active` 开头。`work-board.ts:108` 算 `active: !!item.activeRun || runs.some(active)`。后端 `work-network.ts` 只在 `:387`（续聊）和 `:999`（派出一轮成功）给 `item.activeRun` 赋值，没有任何地方清掉它；后端自己判断「还在不在跑」用的是 results / pending，不是这个字段。所以凡是经任务服务启动过一轮的任务，`task.active` 一直为真，这一轮失败以后按钮也不出现。
- 实测（探针，已从脚本里删掉）：经确认卡派一条任务给「内置 Subagent」，fixture 让第 1 轮直接 `failed`。详情写「等你」「上一轮失败：导出目录读不出来：EACCES exports/」「已经跑了 1 轮」，按钮只有「接手」「取消任务」「更多」。快照里这条任务 `stage:'blocked'`、`uiState:'waiting_you'`、`executions:[{status:'failed'}]`，`activeRun` 仍是 `{taskId:'sub_rerun_1'}`。再等 4 秒不变。
- 实测：在页面里把快照的 `activeRun` 去掉，其余不动，按钮立刻出现，可聚焦，`title` 是那句「用同一个任务再派一次执行…」，按回车发出 `POST beings://desktop/api/work/items/{id}/runs`，返回 200 `{"task_id":"sub_rerun_2","status":"running"}`，详情变成「在做」「已经跑了 2 轮」。按钮和接口都是通的，缺的只是可见条件。这一步改了页面里的数据，不能当成断言留下。
- 为什么 jsdom 是绿的：`tests/work-ui.test.ts:251` 用样例数据，`:270` 手造的 item 没有 `activeRun`。两处都没有经过后端启动一轮。
- 没动：产品代码；也没有改 fixture 去造一条「跑过一轮但没有 `activeRun`」的任务，那样断言会绿，但验的不是真实数据。
- 建议：二选一。后端在这一轮的结果收齐（`failed` / `cancelled` / `timeout` / `succeeded`）时清掉 `item.activeRun`；或者渲染层不看 `item.activeRun`，只看 `runs.some(active)`。定了以后这条断言可以补：派一条给执行器、让第 1 轮失败、等按钮、聚焦、回车、等「已经跑了 2 轮」。

### H2. 加了的断言

`rg -c assert` 从 121 到 136，文件从 750 行到 817 行，没有删改原有的行（`git diff --numstat` 是 `67 0`）。

| 对应 | `assert` | 等待 | 验的是什么 |
|---|---|---|---|
| 决定 | 13 | 2 | Being 经 `beings://desktop/api/work/decisions` 开一条决定返回 201；详情开着时决定卡自己出现；标题下写「有一条决定等你」；卡整张在「检查」区上面（按屏幕位置）；正好两个选项，各带后果；按钮是「选 A：…」「选 B：…」「先不决定」；点「选 A」后 `decide` 返回 200、记的是 `decided` 和 A；详情收成一行「已定：问题 → A. 标签 · 你」；卡和三个按钮都不在了；「有一条决定等你」不在了；动态多一行「你：决定已下：…」 |
| 再执行一轮 | 0 | 0 | 见 H1 |
| 复制链接 | 2 | 2 | 任务「更多」菜单里有「复制链接」；点之前剪贴板那头没收到过东西；点之后提示「任务链接已复制」；收到的是非空字符串 |

- 决定卡不是读者点出来的，是靠看板每 5 秒一次的刷新出现的，等的是默认的 12 秒。Playwright 给 Electron 页面开了焦点模拟，窗口不在前台时 `visibilityState` 也是 `visible`，这次刷新不会停。
- 「复制链接」读的是测试 main 里 `beings:clipboard-copy` 的替身（`globalThis.workCopied`），不是系统剪贴板。产品里这一步是 `shell-ipc.ts` 的 `clipboard.writeText`，脚本没有走到它；走到的是菜单项、渲染层的 `copyText`、preload、IPC。没有改成读系统剪贴板，是因为那会覆盖跑测试的人剪贴板里的东西。
- 没有钉「怎么改主意」。真实后端对已定的决定再 `decide` 返回 409，界面出报错条，见 B11。「已定以后不可再选」验的是卡收起、三个按钮消失。

### H3. 复跑（`9529066` 加本轮改动）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | |
| `node tests/work-electron.mjs` | 0 | 连跑两遍都是 0 |
| `npx vitest run` | 1 | `1 failed \| 1754 passed \| 35 skipped (1790)`，失败的只有 `tests/portal-orphan.test.ts` |

`portal-orphan` 的报错原文（用例「recovers a real detached child after its owner crashes, with profile, Being and process identity checks」，`desktop/main/portal/background.ts:29`）：

```
Error: python3 (1): Traceback (most recent call last):
  File "<string>", line 83, in <module>
RuntimeError: Portal identity changed
```

和 A1、G2 记的是同一条。没改这个测试，也没改 `background.ts`。本轮没有跑 `npm run build:web` 和 `npm run test:workspace-ui`。
