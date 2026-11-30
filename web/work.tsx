// Review-only entry: the Work board exactly as the desktop client renders it, served by `build:web`.
// The task service is not reachable from a browser, so the board shows its labelled sample tasks.
// `?case=empty`, `?case=nogoal` and `?case=multi` show the sample in its other shapes (`workSampleCases`).
import { useState } from "react";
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
const sample = new URLSearchParams(location.search).get("case") || "";
const board = new WorkBoardModel(work, Date.now, Object.hasOwn(workSampleCases, sample) ? workSampleCases[sample as keyof typeof workSampleCases] : undefined);
work.board = board;
void board.load();
board.watch();

function Preview() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  const [said, setSaid] = useState("");
  useModel(board);
  useModel(work);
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
        {goals && <h1 style={{ margin: 0, fontSize: 15 }}>{work.goal?.title || "长期目标"}</h1>}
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
            tasks={board.tasks}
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
