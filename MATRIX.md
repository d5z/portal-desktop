# MATRIX · EVAL 屏 × 状态

截图在 `/Users/d5/workspace/task-v1/matrix-shots/`。浅色、深色都是 1280×800、scale 1。带 ★ 的屏另有一张 520 宽浅色。深色用 `document.documentElement.dataset.theme = 'dark'`。

| 屏 | 状态 | 浅色 | 深色 | 520 | 怎么到的 | 没拍的原因 |
|---|---|---|---|---|---|---|
| home-progress ★ | empty | home-progress-empty-light.png | home-progress-empty-dark.png | home-progress-empty-520.png | `?case=empty` | |
| home-progress ★ | nogoal | home-progress-nogoal-light.png | home-progress-nogoal-dark.png | home-progress-nogoal-520.png | `?case=nogoal`，点「按进度」 | |
| home-progress ★ | multi | home-progress-multi-light.png | home-progress-multi-dark.png | home-progress-multi-520.png | `?case=multi`，点「按进度」 | |
| home-progress ★ | waiting | home-progress-waiting-light.png | home-progress-waiting-dark.png | home-progress-waiting-520.png | `?case=multi`，点「按进度」。multi 首页已经有「等你」，没有另造数据 | |
| home-progress ★ | alldone | home-progress-alldone-light.png | home-progress-alldone-dark.png | home-progress-alldone-520.png | `?case=alldone`，点「按进度」 | |
| home-goals ★ | multi | home-goals-multi-light.png | home-goals-multi-dark.png | home-goals-multi-520.png | `?case=multi`，点「按目标」 | |
| home-goals ★ | emptygoal | home-goals-emptygoal-light.png | home-goals-emptygoal-dark.png | home-goals-emptygoal-520.png | `?case=multi`，点「按目标」，滚到「弄清客服要不要上自动回复」（还没有任务） | |
| home-goals ★ | donegoal | home-goals-donegoal-light.png | home-goals-donegoal-dark.png | home-goals-donegoal-520.png | `?case=multi`，点「按目标」，再点「做完的目标」 | |
| home-goals ★ | ungrouped | home-goals-ungrouped-light.png | home-goals-ungrouped-dark.png | home-goals-ungrouped-520.png | `?case=multi`，点「按目标」，滚到「没归到目标」 | |
| new | task | new-task-light.png | new-task-dark.png | | `?case=multi&add=task` | |
| new | goal-owner-me | new-goal-owner-me-light.png | new-goal-owner-me-dark.png | | `?case=multi&add=goal`，点单选「我」 | |
| new | goal-owner-being | new-goal-owner-being-light.png | new-goal-owner-being-dark.png | | `?case=multi&add=goal`，点单选「Being」 | |
| new | goal-owner-later | new-goal-owner-later-light.png | new-goal-owner-later-dark.png | | `?case=multi&add=goal`，点单选「先放着」 | |
| new | missing | | | | 在 `?case=multi&add=task` 里填了「整理一下上周的会议记录」，点了「派出去」 | 没拍：派出成功后「+ 新建」立刻收起，缺项那句留在即将卸载的输入行里，页面上没有「已派出」 |
| task ★ | unclaimed | task-unclaimed-light.png | task-unclaimed-dark.png | task-unclaimed-520.png | `?case=multi&open=work_sample_feedback` | |
| task ★ | queued | task-queued-light.png | task-queued-dark.png | task-queued-520.png | `?case=multi&open=work_sample_notes`（你负责，还没有开始） | |
| task ★ | running | task-running-light.png | task-running-dark.png | task-running-520.png | `?case=multi&open=work_sample_csv` | |
| task ★ | check-allpass | task-check-allpass-light.png | task-check-allpass-dark.png | task-check-allpass-520.png | `?case=multi&open=work_sample_mail` | |
| task ★ | decision | task-decision-light.png | task-decision-dark.png | task-decision-520.png | `?case=multi&open=work_sample_tax` | |
| task ★ | failed-refused | task-failed-refused-light.png | task-failed-refused-dark.png | task-failed-refused-520.png | `?case=refused&open=work_sample_backup`（屏上写「执行器没在运行」，原文在「详细」里） | |
| task ★ | done | task-done-light.png | task-done-dark.png | task-done-520.png | `?case=multi&open=work_sample_safari` | |
| task ★ | cancelled | task-cancelled-light.png | task-cancelled-dark.png | task-cancelled-520.png | `?case=multi&open=work_sample_dark` | |
| decision | open-advised | decision-open-advised-light.png | decision-open-advised-dark.png | | `?case=multi&open=work_sample_tax`（有「建议」） | |
| decision | open-unadvised | decision-open-unadvised-light.png | decision-open-unadvised-dark.png | | `?case=multi&open=work_sample_publish`（三个开工答案，没有「建议」） | |
| decision | defer-form | decision-defer-form-light.png | decision-defer-form-dark.png | | `?case=multi&open=work_sample_tax`，点「先不决定」 | |
| decision | decided | decision-decided-light.png | decision-decided-dark.png | | `?case=multi&open=work_sample_tax`，点「只算新订单」 | |
| decision | changed-mind | decision-changed-mind-light.png | decision-changed-mind-dark.png | | 同上先点「只算新订单」，再点「怎么改主意」 | |
| goal | doing-me | goal-doing-me-light.png | goal-doing-me-dark.png | | `?case=multi&goal=goal_sample_site`（负责人你） | |
| goal | doing-being-told | goal-doing-being-told-light.png | goal-doing-being-told-dark.png | | `?case=told&goal=goal_sample_billing` | |
| goal | not-told | goal-not-told-light.png | goal-not-told-dark.png | | `?case=untold&goal=goal_sample_billing` | |
| goal | empty | goal-empty-light.png | goal-empty-dark.png | | `?case=multi&goal=goal_sample_replies` | |
| goal | done-conclusion | goal-done-conclusion-light.png | goal-done-conclusion-dark.png | | `?case=multi&goal=goal_sample_support` | |
| topbar | updates | topbar-updates-light.png | topbar-updates-dark.png | | `?case=multi`，点「7 条新动态」 | |
| topbar | notes | topbar-notes-light.png | topbar-notes-dark.png | | `?case=empty`，点「1 条提醒」（这一屏没有新动态） | |
| topbar | none | | | | | 没拍：样例一加载就带「1 条提醒」，这条不在样例数据里，清不掉 |
| chat | open | | | | | 没拍：预览只渲染 Work 看板，没有桌面的聊天分栏 |
| chat | closed | | | | | 没拍：同上，没有可收起的对话栏 |
| chat | narrow-auto-closed | | | | | 没拍：窄窗自动收起写在桌面壳里，预览进不去 |

拍了 33 格，没拍 5 格。
