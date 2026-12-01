// Review-only entry: the Work board exactly as the desktop client renders it, served by `build:web`.
// The task service is not reachable from a browser, so the board shows its labelled sample tasks.
// `?case=empty`, `?case=nogoal` and `?case=multi` show the sample in its other shapes (`workSampleCases`).
// `?case=refused`, `?case=returned`, `?case=notrun` and `?case=told` are the multi sample with one field rewritten. `?case=alldone` closes what is still open.
// `?case=untold` is the told update with the report that never got through.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../desktop/renderer/app/styles.scss";
import { WorkModel } from "../desktop/renderer/app/models/work";
import { WorkBoardModel } from "../desktop/renderer/app/models/work-board";
import { workSampleCases } from "../desktop/renderer/app/models/work-view-fixtures";
import { WorkBoard } from "../desktop/renderer/app/components/work-board";
import { WorkGoalsPanel } from "../desktop/renderer/app/components/work-goals";
import styles from "../desktop/renderer/app/components/work.module.scss";
import { useModel } from "../desktop/renderer/shared/hooks/use-model";

const readOnly = "这是界面预览：目标页上的改动存不下来。任务上的改动（派任务、归目标、交接）改的是样例，可以试。";

/**
 * The page of a goal reads the goals of the Being from the task service. Here there is none to read, so it reads the
 * goals of the sample. Nothing it would write is written: it says so instead.
 */
class PreviewWork extends WorkModel {
  board?: WorkBoardModel;
  override get goals() {
    return this.board?.data.goals || [];
  }
  override get projects() {
    return this.board?.data.projects || [];
  }
  override async saveGoal(): Promise<void> {
    throw new Error(readOnly);
  }
  override async linkProject(): Promise<void> {
    throw new Error(readOnly);
  }
}

const work = new PreviewWork();
work.configure("preview");
const params = new URLSearchParams(location.search);
const sample = params.get("case") || "";
/** The backup task, with the executor's words replaced by a refused connection, so the detail can be shot saying what that comes to. */
const refused = (now: number) => {
  const data = workSampleCases.multi(now);
  const error = "connect ECONNREFUSED 127.0.0.1:8443";
  return {
    ...data,
    runs: data.runs.map(row => row.id === "sub_sample_backup_1" ? { ...row, error } : row),
    events: data.events.map(event => event.workId === "work_sample_backup" && event.type === "run_finished" ? { ...event, detail: error } : event),
  };
};
/** The newest home-page delivery with one row returned by the reader. */
const returned = (now: number) => {
  const data = workSampleCases.multi(now);
  return {
    ...data,
    verdicts: [...data.verdicts, {
      id: "verdict_preview_returned", criterionId: "work_sample_hero_c2", deliveryVersion: 2, result: "return" as const,
      evidence: "主按钮还是跳到 /login，要改成 /signup。", judgedAt: now, judgedBy: "你", source: "human_confirmed" as const,
    }],
  };
};
/** The same delivery with an executor saying one check could not be run. */
const notrun = (now: number) => {
  const data = workSampleCases.multi(now);
  return {
    ...data,
    verdicts: [...data.verdicts, {
      id: "verdict_preview_not_run", criterionId: "work_sample_hero_c2", deliveryVersion: 2, result: "not_run" as const,
      evidence: "预览环境打不开注册页，没法点主按钮。", judgedAt: now, judgedBy: "Claude", source: "self_report" as const,
    }],
  };
};
/** The multi sample, plus the update that told the Being the billing goal is its own. */
const told = (now: number) => {
  const data = workSampleCases.multi(now);
  const at = now - 35 * 24 * 60 * 60 * 1000;
  const seq = Math.max(0, ...data.events.map(event => event.seq)) + 1;
  return {
    ...data,
    events: [...data.events, {
      seq, id: "event_sample_goal_told", type: "goal_created" as const, at, workId: "",
      actor: { kind: "human" as const, display: "你" }, source: "human_confirmed" as const,
      cause: { kind: "goal" as const, ref: "goal_sample_billing", by: "human" as const, what: "created" as const },
      title: "新建目标：把结算服务做稳", readAt: now,
      wake: { class: "needs_you" as const, sceneId: "desktop-main", at },
    }],
  };
};
/** The multi sample after everything open has been closed, so the home can be shot with nothing left to do. */
const alldone = (now: number) => {
  const data = workSampleCases.multi(now);
  const by = { kind: "human" as const, display: "你" };
  return {
    ...data,
    // A wait is read before a close, so an open task has to drop its wait or it still counts as 等你.
    items: data.items.map(item => item.closed ? item : { ...item, waiting: undefined, closed: { outcome: "done" as const, at: now, by } }),
    goals: data.goals.map(goal => goal.status === "done" ? goal : { ...goal, status: "done" as const, conclusion: goal.conclusion || "都做完了。" }),
  };
};
/** The billing goal, with the update that tried to tell the Being and did not get through. */
const untold = (now: number) => {
  const data = workSampleCases.multi(now);
  const at = now - 35 * 24 * 60 * 60 * 1000;
  const seq = Math.max(0, ...data.events.map(event => event.seq)) + 1;
  return {
    ...data,
    events: [...data.events, {
      seq, id: "event_sample_goal_untold", type: "goal_created" as const, at, workId: "",
      actor: { kind: "human" as const, display: "你" }, source: "human_confirmed" as const,
      cause: { kind: "goal" as const, ref: "goal_sample_billing", by: "human" as const, what: "created" as const },
      title: "新建目标：把结算服务做稳", readAt: now,
      wake: {
        class: "needs_you" as const,
        error: "不知道该在哪个对话里告诉 Being：这个目标下还没有 Being 在对话里处理过的任务，旁边也没有开着的对话。",
      },
    }],
  };
};
const sampleOf = sample === "refused" ? refused : sample === "returned" ? returned : sample === "notrun" ? notrun
  : sample === "told" ? told : sample === "alldone" ? alldone : sample === "untold" ? untold
  : Object.hasOwn(workSampleCases, sample) ? workSampleCases[sample as keyof typeof workSampleCases] : undefined;
const board = new WorkBoardModel(work, Date.now, sampleOf);
work.board = board;
void board.load();
board.watch();

function Preview() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  const [said, setSaid] = useState("");
  useModel(board);
  useModel(work);
  useEffect(() => {
    const goal = params.get("goal");
    const open = params.get("open");
    if (goal) work.openGoals(goal);
    if (open) board.open(open);
    if (params.get("add") === "goal") board.setAdding("goal");
    if (params.get("add") === "task") board.setAdding("task");
  }, [board.loaded]);
  const goals = work.panel === "goals";
  // The desktop client has 返回 in its title bar, and the title of what is open next to it. Here 返回 is the way out
  // of a task, of 「规则与设置」, of 全部 and of the page of a goal.
  const inside = goals || !!board.openId || board.rulesOpen || board.page === "all";
  const back = () => {
    setSaid("");
    if (!goals) return board.show(board.openId || board.rulesOpen ? board.page : "home");
    work.goalId = "";
    work.openPanel("items");
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", width: "100vw", height: "100dvh" }}>
      <header style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 16px", borderBottom: "1px solid var(--line)" }}>
        {inside && (
          <button type="button" onClick={back}>
            返回
          </button>
        )}
        <strong>Work</strong>
        {goals && <h1 style={{ margin: 0, fontSize: 15 }}>{work.goal?.title || "目标"}</h1>}
        <span style={{ flex: 1, color: "var(--secondary)", fontSize: 12 }}>界面预览 · 和桌面客户端是同一套组件</span>
        <button
          type="button"
          aria-pressed={dark}
          onClick={() => {
            document.documentElement.dataset.theme = dark ? "light" : "dark";
            setDark(!dark);
          }}
        >
          {dark ? "换成浅色" : "换成深色"}
        </button>
      </header>
      {said && (
        <p role="alert" style={{ margin: 0, padding: "8px 16px", borderBottom: "1px solid var(--line)" }}>
          {said}
        </p>
      )}
      {goals ? (
        <div className={styles.work}>
          <WorkGoalsPanel
            work={work}
            being={board.data.people.find(person => person.kind === 'being')}
            tasks={board.tasks}
            events={board.data.events}
            openProject={id => {
              board.showProject(id);
              work.openPanel("items");
            }}
            openTask={id => board.open(id)}
            addDirectory={() => setSaid(readOnly)}
            discuss={() => setSaid("这是界面预览：这里没有 Being 可以一起看。")}
            toastError={error => setSaid((error as Error).message)}
          />
        </div>
      ) : (
        <WorkBoard board={board} host={{ openGoal: id => work.openGoals(id) }} />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
