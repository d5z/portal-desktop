# 从目标到交付

在 Being 主对话试试下面的请求。

```text
/work 整理项目里的访谈记录。先整理问题清单，等我验收后，再根据清单写一页摘要。每项结论要能找到原文。先让我看计划。
```

从对话输入框的「＋」菜单选择「事项」，会在草稿中插入 `/work`。选择或发送命令时，事项面板保持原来的开合状态。需要查看面板时，点击左侧的「事项」。

`/work` 会给 Being 附上本轮的事项使用说明。直接说清要查哪些任务、要做到哪一步即可，无需填写工具名、参数或任务编号。

| 想做的事 | 可以这样说 |
| --- | --- |
| 查看本次对话的进度 | /work 查一下这段对话最近的两项任务，包括还没开工的。分别看看要求和执行记录。 |
| 只登记 | /work 登记一条待办「核对访谈引用」，交给 Codex，要求每条引用注明页码。先别开工。 |
| 派发已有任务 | /work 现在让 Codex 开始刚登记的「核对访谈引用」。 |
| 在原会话继续 | /work 让刚才核对引用的 Codex 在原会话再补一轮，标出找不到原文的段落。 |

在「事项」左侧点「正在执行」，可跨项目查看当前 Being 正在运行的任务和独立执行会话。标签旁的数字随执行状态更新。点击标题打开任务详情或原会话，返回后仍在这份列表中。排队、等待输入或审批的任务不计入。只把任务阶段改为「进行中」也不会让它出现在这里。

「待你处理」为空时，仍可能有待办或正在执行的任务。要看全部进度，请说明查询范围。若登记、开工或追加指令后没有及时收到回复，可以在原对话说「先核对刚才的请求和执行记录，只告诉我是否已经收到，别重复操作」。收到启动回执后，还要看执行结果和交付内容才能验收。

在「事项」中，点右上角的「×」可关闭整个事项面板，回到 Being 对话。要留在事项里并返回上一页，点左上角的返回箭头。

## 任务文件放在哪里

新任务和独立会话默认保存在 Portal 工作目录下的 `Work` 子文件夹。要更改默认位置，打开「设置 → Portal → 本机配置 → 工作目录」。选择新目录后可以取消、仅更改目录，或在保存时迁移内容。迁移会复制到空目录，核验后让当前 Being 已复制的独立事项使用新位置，保留原件。已绑定项目、工作树和原执行器会话仍可能需要旧目录。旧版单独设置过的事项目录只供已有任务和会话继续使用。

无需项目文件时，创建任务可选「任务工作目录」，项目只用于归类。创建时在「更多属性」里点「预计工作目录」可预览位置。运行后打开任务的「执行设置」，点目录名可展开完整路径，点行末的复制按钮可直接复制路径。项目和执行会话共用该目录时只显示一行。

工作目录用于读写项目。Work 在任务首次执行、重新执行和续聊时分配独立的交付目录，供执行器存放报告、表格等新增成果。执行时可在「执行设置」复制路径，结束后可在「成果」查看本轮目录。文件仍受执行器权限限制。使用 Markdown 绝对路径链接列出该目录里的文件，相对路径仍从工作目录解析。

独立任务首次执行前归入带文件夹的项目，默认使用项目目录。已有执行目录时，归入前会提示续聊和重跑沿用原目录，原文件不会移入项目。

在「添加资料」中输入相对路径时，Work 从显示的工作目录查找文件。点「核对来源」，核对完整路径后再点「确认添加」。若工作目录和项目目录不同，界面会同时显示两个目录。项目中的同名文件不会替代工作目录中的文件。点「取消」可返回编辑，不会归档。HTTPS 链接可以直接添加。

成果优先打开原件。验收后，预览会标明原件与验收快照是否一致。事项状态和历史版本由客户端单独保管，具体路径见[事项存储规则](work-storage.md)。

## 设置智能体

「设置 → 智能体」只列出支持事项的智能体，包括内置 Subagent、Codex、Claude Code、DeepSeek Harness 桌面端、Antigravity CLI 和 Gemini CLI。也可以从「事项 → ＋」菜单底部打开此页。

点智能体名称，按提示安装、登录或连接。需要登录时，请在工具打开的终端或浏览器里完成操作，返回设置页核对状态。Gemini CLI 可输入 `/auth` 切换账号。使用 DeepSeek Harness 时，请登录桌面端，配置本机连接后重启该应用。

### 同步本地项目和会话

在「事项 → 导入 / 同步」中选择来源。Codex 和 DeepSeek Harness 沿用原有连接。Claude Code、Antigravity 和 Gemini CLI 可直接读取本机历史，即使本机没有安装相应命令。内置 Subagent 和事项创建的会话会自动保留。

可以先按来源分别勾选，点「刷新清单」核对新增内容，再点「同步所选内容」。各来源分别计数，同一目录在事项中合并为一个项目。勾选会话会带入所属项目，也可只保留项目而取消勾选会话。取消同步不会删除原文件。

要移除单条导入会话，右键点击会话行，或在详情中打开「当前会话操作」，选择「移除导入会话」。点「移除会话」后，仅本机的「事项」不再收录这条会话。原始会话、文件和任务都会保留，可通过「导入 / 同步」重新添加。

- **Claude Code 和 Antigravity** 的外部会话标为「只读」，请在原智能体中续聊。Antigravity 的 CLI 和桌面端记录按原生会话 ID 去重。如果本机只保存了摘要，会标为「仅摘要」。
- **Gemini CLI** 的会话在项目和原生 ID 可核对、末轮完整且执行权限允许时，可以从事项继续。只有主动发送才会启动原生续聊。原生记录缺失时，已在事项中保存的轮次仍可查看。

### 默认智能体和新会话

- **默认智能体**在页首选择。可执行时，它会排在新建菜单前面，从「执行记录操作 → 新建执行会话」进入时会预选它。已选的智能体暂不可用时，设置页保留原选择。改回「自动选择」可取消默认项。已有对话、草稿和手动选择保持原样。任务仍按任务或项目设置派发。
- **新建会话**时，在「＋ → 与智能体对话」里选择智能体。新会话和任务只能选当前可执行的智能体。若没有可用项，可从「事项 → ＋ → 智能体」检查登录、启用状态和权限。「仅同步」的智能体仍可导入支持的历史记录。
- **启用和停用**控制外部智能体能否接收新的执行请求。停用默认智能体会清除默认选择，已有记录仍保留。要停止正在运行的任务，请在原会话中取消。
- **权限**与 Being 的电脑操作权限同步。调整此处会同时改变 Being 的权限。若只想限制某个智能体，请展开它并调整「智能体权限」。具体选项见[跟进执行](#跟进执行)。

### 程序路径和更新

- **程序路径**默认由客户端检测。要指定本机已安装的程序，展开「程序路径」并点「选择文件」。Windows 请选择本地盘上的 `.exe`。**请只选择可信程序。** 客户端会运行它检查版本，Codex 和 Antigravity 还会检查通信协议。取消或验证失败会保留原选择。文件被移动或删除后，请重新选择、点「恢复默认命令」或切换到托管版。
- **智能体更新**默认手动操作。托管版安装在客户端目录中，不修改系统安装或 `PATH`。使用托管版后，页面会显示更新选项。已开启提醒或自动更新时，即使切回外部安装也能在这里关闭。只有已启用且空闲的托管版会自动升级。用托管版发起登录后，自动升级会暂停到客户端重启。

## 在项目里创建任务

打开项目，点右上角的「＋」。在「任务」「概览」「执行」「成果」中都可以使用以下方式。

- **新建任务**会打开任务表单并预选当前项目，填写标题和其他要求后点「创建任务」。
- **让 Being 创建任务**会打开主对话，在已有草稿后追加带当前项目引用的创建请求。补充要求并发送后，Being 才会收到请求。
- **与智能体对话**下直接选择 Codex 等执行器。项目已选好，发送第一条消息后，对话就会出现在这个项目的任务列表里。

任务列表和看板默认显示所有阶段，包括已完成和已取消。需要精简时，在「显示」中关闭相应开关。已保存的自定义视图沿用自己的显示设置和筛选条件。

## 从「事项」新建或选择 Agent 对话

「事项」标题旁的「＋」可以新建任务、目标或项目，也可以选择 Agent。要让对话归属某个项目，先打开该项目，再点「事项」旁的「＋」，核对会话列表右上角的项目名。选好智能体后输入第一条消息，发送时才启动执行。Agent 会按当前电脑操作权限使用工具。

- 在项目的「任务」或「执行」里可以找到对话并继续。关联了目标的项目也能直接对话，发起对话不会自动给目标添加计划步骤。
- 已关联文件夹的项目使用该文件夹。只填了名称的项目首次发起对话时会分配本地工作目录，同一 Being 下该项目的对话共用这个目录。没有选中项目时默认显示「独立会话」，可以在发送前改选项目。
- 在当前 Being 内，未发送的文字、附件和模型选择按项目和 Agent 分开暂存。切回原组合可继续编辑，退出客户端后清空。「草稿」表示有未发文字或附件。重新从「＋」选择其他 Agent 会开启新对话，不会自动传递原会话记录。
- Claude Code、Antigravity CLI 和 Gemini CLI 在首条消息和后续轮次都可以添加附件，也可以只发送附件。运行中请等本轮结束再发送。每个文件最大 128 MiB，每条消息的图片合计最大 10 MiB。客户端将副本保存在会话工作目录的 `portal-inputs-…` 子目录中。重试前会检查副本。如果副本已删除或内容有变，请重新添加附件并发送。支持图片输入的 Antigravity CLI 还会直接收到图片内容。
- 如果 Antigravity 因账号所在地区不可用而返回 HTTP 403，对话会显示「执行失败」和服务端原因。确认账号可用后，可以选择「重试这次运行」。
- 用 Tab 移到 Agent 列表后，可用上下方向键选择，按回车打开新对话。

一段独立会话执行成功后，打开「当前会话操作」或会话行菜单，选「纳入任务跟踪」。任务沿用原会话和项目。能核对到最后一轮的本地交付时，任务进入待验收。如果内置执行器还在回收结果，任务先显示为进行中。只有导入历史、没有对应交付时，任务保留为待办，仍能从任务回到会话。重复操作只会打开同一任务。等待期间切到其他页面，完成后会留在当前页。纳入跟踪不会再派发，也不会替你验收。

执行对话中，你发送的任务说明与主对话使用相同的气泡配色。说明里的本地文件链接保留在句子中，点击可预览。执行器回复中的文件仍显示为卡片。

## 在项目下继续对话

事项侧栏默认只显示项目图标和项目名。点「项目」标题可收起或展开整个列表。鼠标移到标题栏时会出现显示设置和「＋」，也可以按 Tab 聚焦操作按钮。触屏上可直接点按。

默认按手动顺序排列。按住项目名上下拖动，展开的会话会跟随项目一起移动。拖到列表边缘可自动滚动，松开保存顺序，按 Esc 取消。触屏可长按项目名再拖动。键盘聚焦项目后，按空格键提起，用上下方向键移动，再按空格键放下。「未分配项目」始终置顶。按名称或创建时间排序时，可从「项目显示设置 → 项目排序」切回「手动排序」恢复上次的顺序。

在「项目显示设置」里打开「执行会话」后，只有一条会话的项目会直接显示它。多条会话默认汇总，点会话数量可展开或收起。每行显示 Agent 图标和会话标题。Codex 使用随主题变色的单色 OpenAI 图标。运行状态、模型和相对时间可以单独关闭。只有执行记录提供了模型名才显示模型。关闭「执行会话」即可回到简洁布局。客户端按 Being 记住排序、显示设置和展开状态。

同一会话的多轮消息合并在一行，按最近一轮的开始时间排序。点会话查看历史，或右键选择「继续与 Codex 对话」回到原会话输入框。也可以用行末的「…」打开菜单。菜单会显示该会话对应的 Agent。打开时不会自动发送消息，只有主动发送后才会继续执行。执行器未就绪或仅支持同步时，可以查看记录。

## 确认计划

在主对话中编辑方案时，可以滚到其他消息查阅资料。回到方案卡后，已填内容和答案仍在。草稿仅在当前对话打开期间暂存，滚动不会提交方案。

在目标草案里点「编辑目标」，确认预期结果、初始任务和验收标准。确认「写摘要」的前置任务是「整理问题清单」，并核对每一步的执行器和验收方式。汇总多份交付时，可在「前置任务」中同时勾选多项。切换到「依赖关系」检查连线，所有前置交付都验收通过后，汇总任务才会自动启动。计划缺少必要信息时，可以先请 Being 补全。

| 操作 | 适合的情况 |
| --- | --- |
| 放入草稿 | 需要再补充要求或文件，确认后自行发送 |
| 创建目标 | 先建目标和任务，稍后安排执行 |
| 创建并开工 | 按确认的安排启动具备执行条件的任务 |

确认请求中断后，沿用原确认记录或相同的 `request_id` 和创建参数，可以取回已创建的任务。升级前选择过模型的任务也适用。要调整模型，请编辑原任务的执行设置。

普通对话中，Being 会根据你的意图、对话上下文和可用权限决定亲自处理还是委派。内置 Subagent 依赖本机环境，可能看不到之前的对话，也可能没有 Being 的工具或应用授权。想明确委派一项独立任务时，可以用 `/subagent`。

主对话中输入 `@` 可引用已有任务。历史回复中出现任务编号不会自动开启事项功能。内置 Subagent 不能通过任务终端直接查询客户端对话或操作事项，需要的背景材料可写入任务说明或作为附件提供。

### 设置放在哪里

| 想做什么 | 入口 |
| --- | --- |
| 定义整体成果和验收条件 | 事项 → ＋ → 新建目标，或打开已有目标后点「编辑目标」 |
| 拆分步骤、安排并行任务或设置前置条件 | 任务详情或目标详情 → 任务编排 |
| 选择单个任务的模型和工作区，设置完成通知、自动启动与审核 | 任务详情 → 执行设置 |
| 设置项目默认执行器、指令、审核方式及审核后的合并通知 | 项目概览 → 项目设置操作 → 项目执行设置，也可从侧栏项目菜单打开 |
| 管理默认智能体、权限、安装和更新 | 设置 → 智能体，或更多事项操作 → 智能体 |
| 和 Being 讨论方案 | 对话中确认方案卡，或在任务里点「起草办理方案」准备对话草稿 |

### 编排任务和目标

在任务标题旁或目标详情的「关联工作」工具栏点「任务编排」。从详情页进入时，点「保存编排」一次提交所有改动。已完成或已取消的任务、已结项的目标需要先重开。

- 从任务进入时，「添加步骤」会在当前任务下建子任务，沿用所在项目。选择一个步骤，点「添加子任务」可以继续拆分。新步骤可在「父任务」中调整归属。已有任务的归属请在任务详情中调整。
- 从目标进入时，每次编辑一个项目，也可选「无项目」。新增步骤直接关联当前目标。如果从「新建目标」或「编辑目标」进入，点「完成编排」只更新草稿。再点「创建目标」或「保存修改」让目标和步骤一起生效，取消则一起放弃。
- 「任务层级」显示归属。「执行顺序」显示需要等待哪些任务。子任务之间默认可以并行。要等所有直接子任务完成后再汇总，可以为父任务选择「全部子任务完成」作为启动条件。

例如，把「设计页面」和「整理文案」分别拖到「核验并交付」上。也可以选中「核验并交付」，在表单里勾选两项前置任务。前两项可以并行，第三项会等两份交付全部验收。选择「前置任务全部验收后」可让它届时自动启动。选「手动启动」时，仍需等前置任务通过，再由你启动。

- 「添加后续」让新步骤等待所选步骤验收。「添加并行」让新步骤使用与所选步骤相同的前置任务。「显示同项目任务」可以引入其他任务作为前置条件，编排范围外的任务在图中只读。
- 选中步骤可填写角色，选择执行器、启动条件和复核人。支持模型选择的执行器可以单独指定模型。项目有本地目录时可选择共享目录、任务专属目录或独立 Git 工作树。展开「任务要求」可以补充说明、交付要求和验收条件。执行角色是给执行器的指令，不授予额外权限。「复核后由我验收」会保留最终的人工验收环节。
- 运行过程中，可修改还未派发的步骤或关闭其「自动启动」。保存后暂停生效，恢复时重新勾选并确认保存。条件已满足时可能马上启动。暂停自动启动仍允许手动派发。「保存后条件满足即启动」的步骤也可以在任务详情的「执行设置」中暂停和重新启用，前置任务仍须全部验收。
- 排队、执行、审批、验收中和已有运行记录的步骤在图中只读。请在任务详情中重试或验收。若修改期间有步骤启动，放弃冲突修改即可继续编辑其他步骤。
- 「编排模板」内置「并行调研与汇总」和「开发、独立评审与交付」。也可以把自己的步骤保存在本机，按 Being 区分。任务编排只复制子步骤，外部引用不会带入模板。套用后保留分工、要求、内部层级和依赖，默认手动启动、人工验收。模型、工作区、自动启动规则、审批及历史交付不会复制。

### 直接安排执行

在「事项」中，拖动任务面板的左边框即可调整侧栏宽度。也可以用 Tab 聚焦分隔条后按左右方向键调整。窄窗口下侧栏浮在任务列表上方，不能拖动调宽。

1. 点「事项 → ＋ → 新建目标」，在目标详情中点「添加任务」即可直接关联，不必先建项目。单项工作也可以直接新建任务。
2. 填写标题，按需选择执行器。在待办状态下，选好执行器或已有项目默认执行器，就能点击「创建并启动」。点「创建任务」或在标题栏按回车只保存。
3. 要稍后分工，在待办任务行点执行器图标进行分配，再点启动按钮。未指定执行器时也可从任务详情让 Being 安排。正在排队或等待回执时请查看进度，不要重复派发。
4. 在任务详情核对交付，选择验收或要求修改。直接关联单个目标且没有项目的任务可从顶部回到目标。相关任务全部完成或取消且至少一项完成后，核对整体结果再点「确认结项」。

智能体需要你选择时，任务会显示「待答复」。在任务详情、「待你处理 → 待答复」或聊天任务卡片里，圆形标记表示单选，方形勾选框表示可多选。提供输入区时，点铅笔可以修改或补充答案。选项不会自动发送。

所有执行器都只收到任务要求、你配置的规则、相关资料和你的消息。事项不会附加提问、输出格式或状态标记要求。任务进度跟随执行器的实际状态。执行成功后进入「待验收」，即使最后没有文字回复。失败、中断、操作被拒绝或缺少必交文件时，可以在任务详情中查看原因。执行器的复核报告供验收时参考，报告文字不会自动通过验收或退回任务。

事项只同步执行器主动发出的提问和选项。Codex 在轮次结束后只有明确提供了选项才会弹出答复框。回复正文里的问句、编号列表和旧记录中的文字选项都不会自动弹出答复框。若任务已暂停，可以在任务详情中点「处理阻塞」补充信息。

- **等待审批**。多个智能体同时申请权限时，每个任务都会显示「等待审批」。桌面端依次显示申请，批准或拒绝只影响当前这一条。等待审批期间不会因长时间没有进展而提醒你核查。派发和执行回执到达前，任务阶段会锁定。如需中止执行，请在原会话中停止并等待回执。
- **执行中提问**。Codex 和 Antigravity 可以在运行中提问。点「提交答复」后答案送回等待中的轮次。多道题逐题提交，全部答完才送给智能体。答复不授予工具权限。
- **一轮结束后提问**。可以在弹窗里直接选择，或稍后回到任务详情。题目较多时，滚动中间的题目和选项即可，底部操作按钮始终可见。全部答完后点「答复并继续」，原会话会收到一条包含所有答案的消息，并开始下一轮。
- **让 Being 选**。点一次就请原对话中的 Being 根据任务要求选择并提交。执行中只委托当前一题，轮次结束后则委托整份表单，每题都要有选项。看到「已请 Being 选」表示请求已发送或排队，你仍可以自己答。先提交的有效答案生效。纯文字填写和工具审批继续由你处理。

选中选项时不会启动下一轮。点「稍后处理」可以先收起弹窗，同一 Being 下的事项面板会保留本次未提交的选择。切换 Being 或退出客户端后，请重新核对答案。原会话已经续跑或换了问题时，旧卡片无法再次提交。

下游交付记录会保留派发时使用的前置版本。前置交付同时包含文件和文字时，下游优先收到归档快照路径，再按指令剩余空间附上该版交付说明。如果前置任务被重开或换了验收版本，聊天卡片会提示变化，并引导你在事项里复核。重新验收原版后，已提交的下游交付仍留在原任务中。

任务由对话创建后，点「查看原消息」可定位首次委托。后续修改另有「查看最近补充」。如果无法唯一核对来源，仍可点「打开来源对话」，客户端不会根据任务名猜测消息。

### 后台任务失败提醒

在「设置 → 通知设置」中开启「桌面通知」和「对话完成与任务失败」。客户端在后台时，任务因执行失败、中断、超时或预算耗尽而需要你处理，每个失败轮次会请求一次系统提醒。点击提醒可打开对应的执行轮次，查看原因并决定是否重试。回执重试或重开客户端不会重复提醒。

如果已配置备用执行器，主执行器因限流等原因自动切换时，客户端保留这次失败记录，不弹出处理请求。备用执行器也执行失败、需要你处理时，提醒会指向备用执行器的失败轮次。

如果备用执行器明确拒绝派发，点击提醒可打开原事项，查看这次派发失败的原因。若已经重试，旧提醒不会弹出新派发的操作。派发结果仍待确认时，客户端会继续核对。

后台任务失败时，客户端不会自动抢占焦点。系统是否展示提醒取决于通知权限和系统设置。如果「通知设置」提示 macOS 拒绝了通知（UNErrorDomain 1），可在「系统设置 → 通知 → Being」核对权限。即使系统拒绝或关闭了桌面通知，也可从「事项 → 待你处理」查看原因，选择重试、放弃或稍后处理。

点击旧提醒仍会定位到原轮。若任务已经续跑，请先点「返回最近轮次」，再操作新一轮。桌面提醒与下方的「执行完成后通知 Being」分开设置。

### 执行完成后通知 Being

在任务详情展开「执行设置」，可勾选或取消「执行完成后通知 Being」。新建任务时也可以设置。编排新增的任务采用默认值。默认开启，每个任务独立设置。排队中的任务在实际启动时读取设置。已启动的轮次保持原设置，下次启动、续跑或重试时使用新设置。

通知发回任务的来源对话。如果任务没有来源对话，或该对话已删除，本轮使用派发对话。任务保留原有的来源记录。阻塞提问和答复回执跟随本轮实际执行的对话，跨对话派发后也在这里继续。任务标题下显示最近一轮的回执状态，历史轮次可在「成果」里查看。「已送达」表示 Being 服务已接收，主动回复可能稍后出现。「未发送」包括关闭通知和取消执行。项目设置了合并回执时，开启通知的任务在审核后发送一次。关闭通知仍保留交付、阻塞答复、指定的审核和验收。

指定 Being 审核后，任务和对话进度区分等待发送、已送达等待接手、已开始审核。只有 Being 确认接手当前版本后才显示审核中。等待时可以在交付详情自行核对并验收，无需重新派发。

Being 接手本版审核后，15 分钟仍没有结论时，任务重新出现在「待你处理」。正在核对同一任务或已为它安排定时复查时，提醒会延后。原对话存在、桌面端正在运行且配套 Portal 支持核查回执时，Being 还会收到一次复查提醒。任务取消、验收完成或交付换版后，旧提醒停止。

## 为并行任务选择模型

1. 打开「设置 → 模型 → subagent」，点「更换」或「配置」。在「默认模型」中选择当前 Being 的自部署模型或已导入的自定义模型，验证并应用。自部署列表实时获取，无需逐个添加。列表为空或读取失败时，设置和任务选择器会隐藏「自部署模型」分组。使用自部署默认模型的任务由网关选型，已指定型号的任务保留原选择。启动时自动回退的型号会在后续同步时尝试恢复。手动保存「网关默认模型」后，即使列表恢复也会继续由网关选型。
2. 要导入自定义模型，在「自定义模型」点「添加模型」，填写接口地址、协议、模型 ID 和所需的密钥，点「验证并保存」。同一接口的其他模型可以复用已保存的密钥。每个 Being 的配置独立。
3. 在主对话方案卡编辑初始任务，或在「事项 → ＋ → 新建任务」选择「内置 Subagent」，展开「更多属性」选择模型。例如让一个任务用自部署模型整理资料，另一个任务用自定义模型检查格式。Codex 和 DeepSeek Harness 仍从各自的列表选模型。
4. 已启动的执行会话可以预选下一轮模型。追加指令仍由本轮模型处理，续聊和重试时使用新选择。选择默认模型可取消指定。要修改已有任务，打开「任务操作 → 高级执行设置 → 配置执行器与环境」。选择「内置 Subagent」后，可在「模型」中选当前 Being 的任一自部署模型或已导入的自定义模型。保存修改后从下次派发生效，其他任务的默认模型不变。读取自部署列表失败时，重新打开弹窗即可重试。
5. 已选配置被移除或更换了接口、模型 ID 时，重新选择后再派发。旧执行记录保留原选择。

自部署模型的思考强度「低」「中等」「高」分别对应网关的 `low`（50）、`high`（75）和 `max`（100）。`glm5.4` 和 `minimaxm4` 不支持关闭思考，旧配置中的「关闭」会使用最低档。自定义接口沿用各自的协议。

## 跟进执行

- **内置 Subagent 排队。** 运行名额已满时，事项会保存排队顺序。Portal 重连期间，排队任务继续等待。内置执行器就绪或有任务结束时，客户端会按顺序尝试启动符合条件的任务。再次遇到满载会保留原位置。无需重复点击启动。
- **长任务和上下文压缩。** 事项派发的执行指令上限为 16,000 个 UTF-8 字节，包含已保存的答复和交付目录提示。超限时不会开工，请按提示缩短任务描述或附加指令后重试。执行器预检期间保存的答复会纳入本轮。如果提示本轮指令已确定，新的答复尚未保存，请在启动完成后重试。长材料请放入附件或工作目录，在指令中标明关键文件、行号和验收条件。内置 Pi 会缩短过长的工具输出，并在上下文不足时生成历史摘要。若摘要为空、被截断或生成失败，本次执行会停止并保留原会话。重试前先核对已写入的文件和执行记录。
- **工作目录。** 首次执行时，项目任务可选项目文件夹、隔离工作树或任务工作目录。无项目或项目未绑定文件夹时，Work 为任务创建独立目录。要处理已有文件，请指定目录或附上文件。内置 Subagent 使用本机 Portal，在设置里检查模型、工具权限和连接状态。如果旧版 Portal 不支持单独设置子代理权限，设置为「每次询问」的内置子代理无法启动、续跑、重试或追加指令。已有任务仍可取消、核对派发状态和发送回执。更新并重启 Portal 后，请在阻塞提示中手动重试。使用 Codex 或 DeepSeek 前，先确认对应执行器已配置。
- **执行器与模型。** 任务指定的执行器优先于项目默认设置。执行器支持选择模型时，可以在任务中指定模型。手动启动和自动启动使用该执行器时，都会沿用任务指定的模型。交付后的独立审核按审核设置执行。
- **统一权限。** Portal 工具、客户端功能和事项操作共用「设置 → 智能体」里的权限，按当前全局设置和智能体的单独限制决定是否询问。无需逐个工具或接口设置。跟随「完全访问」时，读写和编辑文件、列目录、搜索、复制、移动、新建目录和移到回收站都无需逐次确认，工作区外也一样。读取公开网页和执行命令也遵循这一规则。新命令可以在工作区外运行并使用本机网络。
- **文件与审批。** 「每次询问」下，读取工作区内的普通文件无需确认。读取敏感文件、访问工作区外的文件或目录、复制、修改和移动文件时会询问，批量移动需逐项确认。审批时可核对真实路径和文本变更摘要。等待期间文件内容变化会中止本次修改。两种模式都会检查路径和文件版本。批量移动遇到错误时停止，保留已完成的项目。移到回收站失败时不会改为永久删除。
- **操作限制。** 「完全访问」仍受命令执行开关和系统权限限制。「每次询问」下的 Portal 命令获批后仍在工作区离线沙箱内运行。关闭命令执行后，仍可查看工具帮助和查询事项。启动和续跑需开启命令执行。删除目标时一并删除项目、删除项目时一并删除任务，以及导入或同步记录，都需要确认影响范围。

- **单独设置。** 智能体默认跟随 Being。未设置权限时，首次使用和从旧版升级都默认采用「完全访问」。已保存的权限、单独限制和停用状态会保留。可以为支持单独设置的智能体选择更严格的权限。例如，内置子代理单独设为「每次询问」时，即使全局为「完全访问」，也会按需申请。全局设为「每次询问」时，外部执行器可查看已有记录，无法发起新一轮执行。
- **完全访问。** 允许执行的智能体可能直接执行命令、修改工作区外的文件和访问网络。Codex 会在提交前核实权限。若单独选择「按需询问」，Codex 和 DeepSeek 使用只读沙箱，越界操作需用户审批。选择「帮我批准」时，Codex 沿用本机工作区的联网设置并自行审核额外权限。DeepSeek 的「工作区写入」允许直接修改项目文件。Antigravity 支持原生按需询问。Claude Code 和 Gemini CLI 默认无需逐项批准。开始前请核对工作目录。

- **并行任务的审批。** 核对申请中的智能体、任务名和文件路径，再点「允许这一次」。可以展开「查看完整参数」核对文件变更或命令。每次批准只对当前请求生效，其他任务仍需分别处理。Antigravity 的「按需询问」遵循本机 CLI 的规则，部分操作可能直接执行。若 CLI 无法确认权限模式，本轮不会启动。
- **任务分工。** 无依赖的步骤可以并行。为并行任务指定不同的输出文件。选择「创建并开工」后，标有「等待前置」的任务会在前置交付验收通过后自动启动。点开任务，再点「查看前置任务」即可检查交付。在任务的「执行设置 → 自动启动 → 前置任务」中勾选同项目任务，点击「保存前置任务」即可单独保存。一个任务可以同时为多项工作提供交付，父子层级和项目进度不受影响。新保存的前置关系在移除自动启动规则后依然有效，取消勾选并保存才能解除。旧版单任务和全部子任务规则仍按原条件执行。
- **在对话里追问。** 可以问 Being「上次那几件事怎么样了」。查询覆盖当前对话中的待办、排队、执行、等待前置和待验收任务。遇到「核对原派发」时，先查原请求是否已被接收。需要补充要求时，引用具体任务。通过对话更新后，任务详情保留最初来源，并可跳到最近一条已关联的补充消息。
- **进度。** 点击事项小窗打开任务进度。小窗默认在对话右上角，可以拖动，或在获得焦点后用方向键移动。同一客户端的所有会话共用最后一次设置的位置，重启后也会保留。在「事项」中可切换列表和看板。点开任务查看要求、执行记录、产物和来源对话。执行会话里可以查看工具调用及追加指令。
- **核对后追加指令。** 从任务的「执行设置 → 查看会话」进入。查询超时或执行记录与列表不一致时，点「重新核对」。核对期间可继续编辑，发送按钮、快捷键和提交被拒弹窗中的重试都会暂停。也可直接在弹窗里点「重新核对」，恢复后仍需手动重试。若已换轮，草稿会保留。请先查看新一轮的要求，再点「确认当前轮次」。确认只更新草稿的目标，仍要手动点「追加指令」才会发送。若本轮已结束，点「发送」将开始新一轮对话。
- **答复和重试。** 请先核对执行记录。答复发送你填写的新内容，重试会再次执行所选失败轮次的指令，并使用原附件。若 Codex 在接收答复前已换轮，阻塞卡会保留。可稍后重新打开核对，在切换 Being 或退出客户端前请另存未提交的答案。
- **无法指定轮次时。** DeepSeek Harness 运行中不能追加指令。它和从外部导入的 Gemini 会话也无法按指定轮次重试或答复。请在原生客户端处理，或等本轮结束后核对会话，把需要的内容和附件作为新消息发送。原稿不会自动发出。
- **展开和收起分组。** 在「全部任务」或项目任务列表中，点分组名前的箭头，或将焦点移到箭头上按回车。开启系统的「减少动态效果」后，分组会立即展开或收起。
- **查看成果。** 全部成果和项目成果都可以切换列表或缩略图。列表会随窗口宽度调整列宽，缩略图会自动增减每行数量。同名文件可按来源、版本号和结果时间区分。有交付清单时，列表只展示清单中的文件。正文里的参考资料仍可单独打开。缩略图视图中，点图标、标题或下方的来源都可打开预览。点标题下的「待验收」可直接查看该轮交付。打开交付记录不会启动执行。加载较早的记录后，新结果到达时，已加载的记录仍可查看。切换 Being 后只展示该 Being 的记录。
- **打开交付文件。** 当前交付的预览和「打开所在文件夹」优先指向本轮交付目录或工作目录中的原件，所以 HTML 可以加载同级 `assets/` 里的图片。验收后，从文件卡或成果正文打开同一份原件，都会核对它与验收快照是否一致。旧记录没有摘要时会提示无法核对。从文件卡打开时，即使原件改了文件名大小写或换成符号链接，也会用实际打开的内容对照所选验收稿。通过正文中的别名打开时，按实际指向的文件核对。从 Markdown 原件打开同一版交付的其他文件，也能查看差异提示并切换到验收快照。HTML 预览中，指向主文件的别名仍显示本次核对的内容。跳到其他页面时，原来的验收提示会消失。点「刷新」重新读取主文件并核对。图片和样式等相邻资源不参与核对。点「查看验收快照」可核对验收稿，不会覆盖原件。原件缺失时，确认「使用快照」才会打开归档，取消后保持原状。要核对交付当时的内容，在成果的文件菜单选「预览归档快照」。历史版本、版本对比和「另存此版到原件目录」都使用归档，快照可能缺少同目录资源。
- **预览本地文件。** 聊天和事项中的本地文件不受原先的预览大小上限限制。HTML 和图片逐块加载，PDF 随页面读取。读取失败时，预览区会用红字显示原因。解决问题后，点「重试读取」即可重新打开。预览期间文件如有改写，请点「刷新」读取新版。交付归档仍有单独的容量限制。
- **查看文本原文。** 源码、配置、日志、补丁、`Dockerfile`、`.gitignore` 等文件可以直接查看。自定义后缀和无后缀文件也可通过明确的文件链接打开，例如 `[说明](./README)`。支持 UTF-8 和带字节顺序标记（BOM）的 UTF-16。大文本可翻页或输入页码跳转。Markdown 按页排版，较大的 JSON 和 CSV 按原文分页。二进制文件和已识别的凭据文件不会作为纯文本打开。
- **核对缺件。** 执行完成后，文件缺失、无法读取或超限时，任务显示「交付归档失败」。在「成果」查看具体原因。原路径的文件恢复后点「重试归档」，成功后同一轮进入待验收。重试不重跑任务，已发送的完成通知不会重发。若原链接越界、清单有误或漏报必交文件，请通过返工提供正确的清单。每次最多 20 个文件，每个文件最多 32 MiB。任务明确写了「必须交 A/report.txt」时，只返回完成说明无法进入验收。纯文字任务仍可直接交付正文。
- **补交文件。** 待验收时补交新文件或更新同一路径的内容会生成新版，请按新版重新核对。验收后添加的任务资料不会进入原版。要让下游使用补件，请重新交付并验收新版。自动审核和下游使用同一版的归档快照。
- **执行受阻。** 在弹窗里点「让 Being 排查阻塞」，任务、受阻原因和已填备注会加入对话草稿。检查内容后再发送。打开草稿不会重试或放弃任务。
- **待你处理。** 按待答复、待验收、已阻塞或已暂缓筛选。当前分类为空且仍有待办时，点「查看全部待处理事项」返回队列。待验收摘要只有文件路径时，点文件名可展开完整路径，点「查看交付」核对内容。自动审核期间可以查看进度，遇到问题或审核失败时仍会提醒你。
- **答复。** 等待答复时，已有交付版本保持不变。若问题由 Being 提出，答复后可分别核对是否已通知 Being、原会话是否已续跑。需要和 Being 讨论时，先检查插入对话的草稿，再发送。

### 并行执行和待核查

- **并行协作**里，子任务等待答复或执行受阻时，整组仍有任务待处理。还有成员运行时会同时显示执行中。续跑后点成员可打开对应轮次。全部执行完成后，父任务和各项交付仍需按各自的规则验收。
- **待你处理 → 待核查**会列出派发未确认、前置已取消、执行失联或长时间无进展的任务。先打开相应记录核实。前置被取消后，可以重开前置任务、调整依赖或取消后续。系统不会把取消视为验收通过。
- **运行中的等待**按当前轮次判断。支持的智能体报告等待输入或审批后，事项会显示对应原因。轮次或它明确等待的子任务连续 15 分钟没有新进展时，系统只提示核查。静默期间任务仍可完成。无关聊天和同一会话其他轮次的活动不会解除原提醒。
- **原生问题**需要智能体通过受支持的接口提问。Codex 或 Antigravity 连接有效时，答复会发回原请求。同一请求有多题时，全部答完再提交。暂缓不会代替答复。请求已撤回或连接关闭时，请查看原会话，确认后续接。如需授权，请在审批卡上处理。
- **操作遭拒**时，即使智能体写了完成说明，事项也会检查本轮工具回执。相同操作成功重试后再判断交付。只做失败分析的任务可以交付诊断结果。

### 暂时离开电脑时如何处理审批

当前对话的待审批请求直接显示在对话流里。请求来自其他场景，或对应对话尚未打开时，桌面端会弹窗提示。按 Esc 或点关闭可收起弹窗，回来后点「等待审批」重新打开。

核对操作和授权范围后，点「允许这一次」继续，或点「拒绝」结束该申请。若申请的是当前轮次权限，按钮会显示「允许本轮」。从审批卡切换到「完全访问」并成功保存后，只放行当前操作，其他请求继续排队。

允许、拒绝或撤回后，审批卡会消失，对话中不保留权限审批回执。你仍可查看工具执行结果和事项记录。交付验收另行处理。

桌面端和执行器需要保持运行。关闭窗口后仍在后台运行的客户端可以继续等待。退出应用、切换连接、停止任务或上游取消原调用时，请求失效。客户端不会重放已结束的操作。独立的任务时限和云端服务时限仍有效。

### 内置执行器停止后如何处理

在任务详情查看最后一次工具调用、已写入的文件和回执。已经完成的写入不会因为任务中断而回滚。需要继续时，在原会话说明哪些步骤已经完成、哪些操作不能重复。

Antigravity 和 Gemini CLI 在客户端退出时终止的轮次会标记为中断。主动点击「停止本轮运行」并确认后，记录为取消。重试后请答复新一轮的问题，旧问题的答复不会自动提交。

| 现象 | 处理方式 |
| --- | --- |
| 派发待核对 | 重启后，如果上次派发没有确认回执，任务进度、事项和分享摘要都会提示「派发待核对」。在任务小窗点「核对原派发」，进入任务后点「查询原派发」。确认未启动后再重试，结果不明时客户端不会自动再发。 |
| 工具重复失败 | 连续 3 轮整批工具都失败，且工具、参数和错误内容完全相同，Pi 会停止。按执行记录检查路径、权限和环境。修改参数、成功调用工具或追加新指令都会重新计数。 |
| 模型无响应 | 默认连续 300 秒无有效进展会停止等待。生成摘要时，正文和推理增量也算进展，连接保活不算。检查模型连接后重试。 |
| 命令或任务超时 | 前台命令默认 30 秒，最长 300 秒。长命令可改用后台执行并轮询。每个进程管理器最多同时运行 10 个后台命令。显式指定的任务总时限为 30 秒至 6 小时，从任务登记起计入工具准备和执行时间。 |
| Portal 或执行器退出 | Portal 重启后，会把未结束的任务标为中断。若结果文件尚未生成，可从当前轮已落盘的可见文字恢复末尾最多 8 KiB。核对产物后再重试，部分进度不能作为完成凭据。 |

## 验收与返工

1. 打开「整理问题清单」的交付，检查文件是否可读，并按该轮要求核对引用和原文。执行器运行结束后，仍需确认交付满足要求。
2. 在「分项验收」中对照计划里的标准编号，点「记录结论」填写每项结论和依据。要求变更后按新要求复核。审核执行器生成的报告可作为证据，交付文件来自执行任务本身。
3. 需要修改时，标记退回项并点「起草返工意见」。在原执行会话确认并发送。新一轮交付保留独立版本。
4. 验收前先看哪些任务将在这次验收后满足自动启动条件，其中包括已到定时时间、还在等待前置交付的任务。实际启动仍需检查执行器名额和阻塞。在摘要的「派发时采用的前置交付」中可以打开清单当时的版本。清单重开、改版或验收依据变化时，自动验收暂停，依赖本次验收的任务继续等待。可按最新已验收材料重新启动独立执行，或在任务详情中对照派发版和当前版，勾选确认后按原输入验收。提交前若前置再次变化，需要重新核对。「活动与历史」会记录沿用旧输入的决定。
5. 目标页按标准列出文字完全相同的分项审核记录，点击可查看对应交付。没有匹配时需人工核对。直接关联到其他目标的任务也需单独确认是否符合该目标的要求。到「成果」查看已采用的交付。交付都通过后，打开目标，点标题左侧的靶心图标，选择「已完成」结项。结项后图标变为对勾。目标状态与任务进度分别保存。

## 遇到问题

| 现象 | 先检查 |
| --- | --- |
| 创建后没有启动 | 是否选择了「创建并开工」，是否仍有待验收的前置任务、待答复的问题或权限请求 |
| 启动时又显示「等待前置」 | 首次派发前会复查前置任务。若有任务重开，需重新验收，之后手动任务可再次启动，排队任务会保留顺序并自动继续。前置任务被删除时，先调整依赖，再重新派发 |
| 内置执行超时或模型长时间没有响应 | 指定的任务总时限包含准备工具的时间。中断时执行记录会保留最近一轮已经输出的文字。重试前先检查已写入的文件和工具回执 |
| 客户端在派发准备期间退出 | 如果请求尚未提交，重启后可重新启动手动任务。排队和自动任务会保留原安排。已有派发记录时先核对原派发 |
| 运行失败 | 查看原执行记录中的错误、工作目录、模型和权限，修正后从原会话重试 |
| 找不到已结束的任务 | 在「全部任务」清除筛选并展开已结束的分组，检查当前 Being 和项目 |
| 事项界面与说明不同 | 启用接管事项入口的插件后会显示插件界面。可在工具库停用该插件，恢复内置视图 |

排查 Being 的工具调用时，可以查看[事项参数示例与回执说明](architecture.md#being-如何调用事项工具)。插件作者可参考 [Grove SDK 的任务问答与回执](../DEVELOPER-API-SDK.md#任务问答与回执)和[事项接口定义](../plugins/sdk/work.d.ts)。

## Agents in Work

**Settings → Agents** lists the agents that support Work tasks and chats. These include the built-in Subagent, Codex, Claude Code, DeepSeek Harness desktop, Antigravity CLI and Gemini CLI. You can also open this page from **Work → + → Agents**.

Pending approvals appear in the active chat. Requests from other contexts or chats that aren’t open appear in a desktop dialog. Check the agent, task and target path before approving. Approving once or saving **Full access** from the card releases only the current operation. Other requests stay queued.

Once a request is approved, declined or withdrawn, the card disappears without leaving an approval receipt in chat. You can still review tool results and task records. Delivery acceptance is a separate step.

Select an agent to install, sign in or connect. Complete sign-in in the terminal or browser that opens, then return to Settings to check the status. Use `/auth` in Gemini CLI to switch accounts. For DeepSeek Harness, sign in to the desktop app, configure the local connection and restart that app.

- **Default agent** puts your selection first in the create menu and preselects it for **Run history actions → New run session** when available. Settings retains your choice if the agent becomes unavailable. Choose **Automatic** to clear it. Existing sessions, drafts, explicit selections and task or project assignments stay unchanged.
- **New sessions** start under **+ → Chat with an agent**. New sessions and tasks only offer agents that can run now. If none are available, check sign-in, permissions and execution switches in **Work → + → Agents**. You can still import supported history from agents marked **Sync only**.
- **Permissions** controls computer access for Being and its agents. The default is **Full access**, which allows commands, network access and file changes outside the workspace. Saved restrictions and disabled agents are preserved. Use **Agent permissions** to restrict an individual agent when supported. Under **Ask every time**, you can review existing external sessions. Starting or continuing an external Work run requires **Full access** and execution enabled. Codex automatic review uses the network setting of the local Codex workspace.
- **Portal tools, client features and Work** use the same permission settings. Each request follows the current global setting and any stricter agent setting. With **Full access**, Portal can read, write, edit, list, search, copy and move files, create directories and move files to the trash without asking each time, even outside the workspace. This includes public web reads and commands. New commands can use external working directories and the host network. A built-in Subagent set to **Ask every time** still asks when required.
- **File checks** cover paths and file versions in both modes. Under **Ask every time**, ordinary reads inside the workspace need no approval. You’ll be asked before reading sensitive files, accessing files or folders outside the workspace or making changes.
- **Other restrictions** still apply, including execution settings and OS permissions. With **Ask every time**, approved Portal commands run in the offline workspace sandbox. You still confirm imports, sync changes and deletions that also remove related projects or tasks. Antigravity uses local CLI rules to decide when to ask. Work stops before dispatch if the CLI cannot confirm the requested mode.
- **Disabling** an external agent prevents new launches from the client and clears its default selection. Your history stays available. Cancel an active run in its session.
- **Program path → Choose file** lets you select an executable. Windows requires a local `.exe`. **Choose only a trusted program.** The client runs it to verify its version and checks the protocol for Codex and Antigravity. Cancellation or a failed check preserves the previous choice. If the file moves, select it again, choose **Restore default command**, or switch to a managed copy.
- **Agent updates** are manual by default. Update preferences appear when you use a managed copy and stay visible when notifications or automatic updates are on. The client automatically updates only idle, enabled managed agents. Starting sign-in pauses automatic updates for that agent until the client restarts. A managed copy leaves the system installation and `PATH` intact.

### Plan tasks and goals

Open **Task orchestration** beside a task title or under **Linked work** on a goal. **Add step** creates a subtask of the current task or links a new task to the goal. You can edit one project at a time. Tasks that have started and references from outside the plan stay read-only.

Use **Task hierarchy** to check parent links and **Run order** to set prerequisites. **Add next** waits for the selected step. **Add parallel** copies its prerequisites. To combine two deliveries, drag both steps onto the same downstream task or select both prerequisites in its form. Choose when to launch, who reviews the delivery and whether to require human acceptance. Set a model and working folder where supported.

**Save plan** applies all changes together. Automatic steps can start immediately if their conditions are met. When planning inside a goal form, **Done planning** returns to the draft and changes take effect when you save the goal. **Templates** creates fresh steps with manual launch and human acceptance.

### Replies and retries

Enable **Desktop notifications** and **Chat completion and task failures** in notification settings. While the client is in the background, it requests one alert for each failed, interrupted, timed-out or over-budget run that needs your attention. Click the alert to open that turn and review the cause before retrying. Work keeps blocked tasks available when desktop notifications are off. Delivery to Being has its own setting.

During an automatic switch to a backup executor, the primary failure stays in the history without triggering an alert. If the backup rejects the dispatch, the alert opens the original task. An old alert cannot trigger actions for a later retry. Work continues checking dispatches that have no definitive receipt.

A reply sends the answers you entered. A retry repeats the selected failed turn with its original attachments. If Codex has moved on, review the conversation before taking another action. Save unsent answers separately before switching Being or quitting.

DeepSeek Harness cannot accept instructions for a specific running turn here. Turn-specific retries and replies are also unavailable for Harness and imported Gemini sessions. Use the native app or review the conversation after the turn ends and explicitly send a new message. Work keeps your draft and never redirects it automatically.

### Working folders and task materials

If you assign a standalone task to a project before its first run, it uses the project folder by default. If the task has already run, Work shows its original folder before you save the assignment. Follow-ups and reruns keep using that folder. Files stay in place.

Work assigns a separate delivery folder for new task runs and follow-ups. Use absolute Markdown links for files in this folder. You can still deliver project files from the working folder. The executor keeps its existing permissions.

Use explicit file links such as `[Notes](./README)` to open text files with custom extensions or no extension. The desktop client reads UTF-8 and UTF-16 with a byte order mark (BOM). Large text files support direct page jumps. Recognized credentials and binaries are excluded from plain text preview. If a local file cannot be read, the preview shows the reason in red. After resolving the issue, choose **Retry** to reopen it.

If the run finishes but archiving fails, open **Results**, restore the files at their original paths, and choose **Retry archiving**. Work keeps the same result ID and sends the delivery to review only after archiving succeeds. Ask for a revision when the file list or paths need to change.

In **Add materials**, relative paths start in the working folder. When the project folder differs, Work shows both folders. Choose **Check source** and verify the full path, especially if both folders contain a file with the same name. **Confirm and add** saves the file reference. **Cancel** returns to editing without archiving anything. HTTPS links can be added directly.

### Sync local projects and sessions

In **Work → Import / Sync**, choose Codex, DeepSeek Harness, Claude Code, Antigravity CLI or Gemini CLI. The last three can read local history without the executable. Work keeps its own sessions, including built-in Subagent runs, automatically.

Select sessions across sources, refresh the list and sync your selection. Work groups sessions in the same directory under one project. Clear the individual sessions to keep just the project. Removing a selection leaves the original files intact.

To remove one imported session, right-click its row or open **Current session actions** in the session details. Choose **Remove imported session**, then **Remove session**. This removes the session from Work on this device only. The original session, files and tasks stay intact. You can add the session back from **Import / Sync**.

External Claude Code and Antigravity sessions are read-only. Antigravity combines CLI and desktop records by native ID and labels entries that have only a summary. When the directory and ID match, the last turn is complete and execution is allowed, sending a message can resume the original Gemini CLI session. Archived turns remain readable if the native file disappears.
